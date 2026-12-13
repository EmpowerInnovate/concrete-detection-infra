import { expect, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { announce, waitForGitHubSignIn } from './signin';
import { checkInputs, type WorkflowInput } from './workflow';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Page object for GitHub Actions: start a workflow_dispatch workflow and follow its run.
 * All GitHub selectors live here.
 */
export class GitHubActions {
  constructor(
    readonly page: Page,
    readonly repo: string,
  ) {}

  private get repoUrl() {
    return `https://github.com/${this.repo}`;
  }

  /** Navigate; if you're not signed in to GitHub, wait for you to sign in, then retry. */
  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    if (await waitForGitHubSignIn(this.page, this.repo)) {
      await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    }
  }

  private async runIds(page: Page = this.page): Promise<Set<string>> {
    const hrefs = await page
      .locator('a[href*="/actions/runs/"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
    return new Set(hrefs.map((h) => h.match(/\/actions\/runs\/(\d+)/)?.[1]).filter((x): x is string => !!x));
  }

  /**
   * The "Run workflow" form field for an input. GitHub names fields `inputs[<id>]` and labels them
   * with the input's description, so try the name first, then the description from the YAML.
   */
  private async field(panel: Locator, input: string, def: WorkflowInput): Promise<Locator> {
    // The form can still be rendering its inputs; look again for a while before giving up.
    const deadline = Date.now() + 20_000;
    for (;;) {
      const found = await this.findField(panel, input, def);
      if (found) return found;
      if (Date.now() > deadline) break;
      await this.page.waitForTimeout(1_000);
    }
    throw new Error(`Workflow input "${input}" not found in the "Run workflow" form. Update lib/github.ts.`);
  }

  /** One attempt to find the field of an input; null if it isn't there (yet). */
  private async findField(panel: Locator, input: string, def: WorkflowInput): Promise<Locator | null> {
    const byName = panel.locator(`[name="inputs[${input}]"]`);
    if (await byName.count()) return byName.first();
    if (def.description) {
      // GitHub collapses runs of spaces in the label and adds " *" to required inputs, e.g.
      // "Cloud provider to use *". Match the description from the start, whitespace-tolerant.
      const words = def.description.trim().split(/\s+/).map(escapeRe).join('\\s+');
      const label = new RegExp(`^\\s*${words}\\s*\\*?\\s*$`);
      const byRole = panel.getByRole('combobox', { name: label }).or(panel.getByRole('textbox', { name: label }));
      if (await byRole.count()) return byRole.first();
      const byLabel = panel.getByLabel(label);
      if (await byLabel.count()) return byLabel.first();
      // Fallback: the element whose text is the description, then the first field after it
      // (GitHub doesn't always link the label to its field).
      const tag = `e2e-${input}`;
      const found = await panel.evaluate((root, [desc, tagValue]) => {
        const norm = (t: string) => t.replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
        const want = norm(desc);
        const labels = [...root.querySelectorAll('label, legend, span, p, div')].filter(
          (e) => norm(e.textContent ?? '') === want && !e.querySelector('input, textarea, select'),
        );
        const fields = [...root.querySelectorAll('input:not([type=hidden]), textarea, select, button[aria-haspopup]')];
        for (const l of labels) {
          const byFor = (l as HTMLLabelElement).htmlFor && root.ownerDocument.getElementById((l as HTMLLabelElement).htmlFor);
          const f = byFor || fields.find((x) => l.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
          if (f) {
            f.setAttribute('data-e2e-input', tagValue);
            return true;
          }
        }
        return false;
      }, [def.description, tag] as const);
      if (found) return panel.locator(`[data-e2e-input="${tag}"]`).first();
    }
    return null;
  }


  /** True if the form field already shows `value`. */
  private async hasValue(panel: Locator, input: string, def: WorkflowInput, value: string): Promise<boolean> {
    try {
      const field = await this.field(panel, input, def);
      const kind = await field.evaluate((el) => `${el.tagName.toLowerCase()}:${(el as HTMLInputElement).type ?? ''}`);
      if (kind === 'input:checkbox') return (await field.isChecked()) === (value === 'true');
      if (kind.startsWith('button')) return (await field.innerText()).includes(value);
      return (await field.inputValue()) === value;
    } catch {
      return false;
    }
  }

  private async setField(panel: Locator, input: string, def: WorkflowInput, value: string) {
    const field = await this.field(panel, input, def);
    const kind = await field.evaluate((el) => `${el.tagName.toLowerCase()}:${(el as HTMLInputElement).type ?? ''}`);
    if (kind.startsWith('select')) {
      await field.selectOption(value);
    } else if (kind === 'input:checkbox') {
      await field.setChecked(value === 'true');
    } else if (kind.startsWith('button')) {
      // Newer GitHub UI renders choice inputs as a dropdown button with a menu.
      await field.click();
      await this.page
        .getByRole('menuitemradio', { name: value, exact: true })
        .or(this.page.getByRole('option', { name: value, exact: true }))
        .first()
        .click();
      await expect(field).toContainText(value);
    } else {
      await field.fill(value);
      await expect(field).toHaveValue(value);
    }
  }

  /** Workflow page each started run belongs to; its run list shows the run's status. */
  private workflowPageOf = new Map<string, string>();

  /**
   * The "Run workflow" dialog opens with a spinner ("Loading workflow details.") and a disabled
   * "Run workflow" button; its inputs appear only after that. Wait for it (a big workflow takes a few seconds).
   */
  private async waitForFormLoaded(panel: Locator): Promise<void> {
    await panel
      .getByText(/Loading workflow details/i)
      .first()
      .waitFor({ state: 'hidden', timeout: 60_000 })
      .catch(() => console.log('  The "Run workflow" form is still loading after 60 s - trying anyway.'));
    await expect(panel.getByRole('button', { name: 'Run workflow', exact: true }).last())
      .toBeEnabled({ timeout: 30_000 })
      .catch(() => {});
  }

  /** Opens the workflow, fills "Run workflow" with `inputs`, starts it and returns the run URL. */
  /**
   * Opens the workflow's "Run workflow" form and starts a run; returns the run URL.
   *
   * manual (default): pre-fills what it can, puts the secret input (the key) on the clipboard,
   *   then WAITS for you to check/enter the inputs and click "Run workflow" yourself. The page you
   *   type in is never reloaded; a background tab watches for the new run.
   * auto: fills every input and clicks "Run workflow" itself.
   */
  async startWorkflow(
    workflowFile: string,
    inputs: Record<string, string>,
    secretInputs: string[] = [],
    opts: { manual?: boolean; manualWaitMs?: number; notes?: string[] } = {},
  ): Promise<string> {
    // Checks names and choice values against the YAML (which also proves it has workflow_dispatch)
    // before touching GitHub.
    const defs = checkInputs(workflowFile, inputs);
    const workflowUrl = `${this.repoUrl}/actions/workflows/${workflowFile}`;

    await this.goto(workflowUrl);
    if (/not found/i.test(await this.page.title())) {
      throw new Error(`${this.repoUrl} not found - the signed-in GitHub account has no access to it, or GITHUB_REPO is wrong.`);
    }

    const runButton = this.page.getByRole('button', { name: 'Run workflow', exact: true }).first();
    await expect(runButton, 'No "Run workflow" button: the signed-in account needs write access to the repo').toBeVisible({
      timeout: 60_000,
    });
    // Let the run list load so existing runs aren't mistaken for the new one.
    await this.page.locator('a[href*="/actions/runs/"]').first().waitFor({ timeout: 15_000 }).catch(() => {});
    const before = await this.runIds();

    // The form is a dialog named "Run workflow" (older GitHub: a dropdown with a form).
    const dialog = this.page.getByRole('dialog', { name: /run workflow/i }).first();
    const legacyForm = this.page.locator('form[action*="/actions/manual"]').filter({ visible: true }).first();
    const opened = (l: Locator, timeout: number) => l.waitFor({ state: 'visible', timeout }).then(() => true, () => false);
    // GitHub renders the button before its click handler is attached, so a click right after the
    // page loads can do nothing. Click until the form really opens.
    let panel: Locator = dialog;
    let formOpen = false;
    for (let attempt = 1; attempt <= 5 && !formOpen; attempt++) {
      if (attempt > 1) console.log(`  "Run workflow" form did not open - clicking again (attempt ${attempt}/5)`);
      await runButton.click();
      if (await opened(dialog, 8_000)) {
        panel = dialog;
        formOpen = true;
      } else if (await opened(legacyForm, 1_000)) {
        panel = legacyForm;
        formOpen = true;
      } else {
        await this.page.waitForTimeout(2_000);
      }
    }
    if (!formOpen && !opts.manual) throw new Error('The "Run workflow" form did not open.');
    if (formOpen) await this.waitForFormLoaded(panel);

    const shown = (input: string, value: string) =>
      secretInputs.includes(input) ? `(key, ${value.length} characters)` : value;

    if (opts.manual) {
      return this.waitForManualRun(workflowUrl, panel, defs, inputs, secretInputs, before, shown, opts);
    }

    for (const [input, value] of Object.entries(inputs)) {
      await this.setField(panel, input, defs[input], value);
      console.log(`  ${input} = ${shown(input, value)}`);
    }

    await panel.getByRole('button', { name: 'Run workflow', exact: true }).last().click();

    // The new run appears in the list after a few seconds.
    let runId = '';
    await expect(async () => {
      await this.page.goto(workflowUrl, { waitUntil: 'domcontentloaded' });
      await this.page.locator('a[href*="/actions/runs/"]').first().waitFor({ timeout: 10_000 }).catch(() => {});
      runId = [...(await this.runIds())].find((id) => !before.has(id)) ?? '';
      expect(runId, 'new workflow run').not.toBe('');
    }).toPass({ timeout: 180_000, intervals: [5_000] });

    const runUrl = `${this.repoUrl}/actions/runs/${runId}`;
    this.workflowPageOf.set(runUrl, workflowUrl);
    return runUrl;
  }

  /** Copy text to the clipboard (xclip / xsel / wl-copy). Returns false if none is installed. */
  private copyToClipboard(text: string): boolean {
    const tools: [string, string[]][] = [
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']],
      ['wl-copy', []],
    ];
    for (const [cmd, args] of tools) {
      try {
        execFileSync(cmd, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5_000 });
        return true;
      } catch {
        // not installed / no display - try the next one
      }
    }
    return false;
  }

  /**
   * Manual mode: pre-fill (best effort), tell you what to enter, then wait until YOU click
   * "Run workflow". A background tab polls the run list so the form you type in is never reloaded.
   */
  private async waitForManualRun(
    workflowUrl: string,
    panel: Locator,
    defs: Record<string, WorkflowInput>,
    inputs: Record<string, string>,
    secretInputs: string[],
    before: Set<string>,
    shown: (input: string, value: string) => string,
    opts: { manualWaitMs?: number; notes?: string[] },
  ): Promise<string> {
    const filled: string[] = [];
    const formOpen = await panel.isVisible().catch(() => false);
    const problems: Record<string, string> = {};
    // Two passes: the form can still be rendering (or re-render) while the first pass types.
    for (let pass = 1; pass <= 2 && formOpen; pass++) {
      if (pass === 2) await this.page.waitForTimeout(1_500);
      for (const [input, value] of Object.entries(inputs)) {
        if (pass === 2 && (await this.hasValue(panel, input, defs[input], value))) continue;
        try {
          await this.setField(panel, input, defs[input], value);
          delete problems[input];
        } catch (e) {
          problems[input] = (e as Error).message.split('\n')[0]; // you enter it yourself
        }
      }
    }
    for (const input of Object.keys(inputs)) {
      if (await this.hasValue(panel, input, defs[input], inputs[input])) filled.push(input);
      else console.log(`  not pre-filled: ${input}${problems[input] ? ` (${problems[input]})` : ''}`);
    }
    const secret = secretInputs.map((i) => inputs[i]).find(Boolean);
    const inClipboard = secret ? this.copyToClipboard(secret) : false;

    const lines = [
      'ACTION NEEDED: check the "Run workflow" form in Chrome and click "Run workflow"',
      formOpen
        ? `The form is open on ${workflowUrl}`
        : `Open it yourself: ${workflowUrl} -> "Run workflow"`,
      filled.length === Object.keys(inputs).length
        ? 'All inputs are pre-filled - just check them. Values:'
        : `Pre-filled ${filled.length} of ${Object.keys(inputs).length}; enter the others (marked *). Values:`,
      ...Object.entries(inputs).map(
        ([input, value]) => `  ${filled.includes(input) ? ' ' : '*'} ${input} = ${shown(input, value)}` +
          (secretInputs.includes(input) && !filled.includes(input)
            ? (inClipboard ? '  <- in your clipboard, paste it' : '  <- copy it from the file below')
            : ''),
      ),
      ...(opts.notes ?? []),
      `Waiting up to ${Math.round((opts.manualWaitMs ?? 20 * 60_000) / 60_000)} minutes for the new run...`,
    ];
    announce(lines);
    await this.page.bringToFront();

    // Watch for the new run in a separate tab, so the form isn't reloaded while you type.
    const watcher = await this.page.context().newPage();
    await this.page.bringToFront();
    const deadline = Date.now() + (opts.manualWaitMs ?? 20 * 60_000);
    let runId = '';
    try {
      while (Date.now() < deadline && !runId) {
        await watcher.goto(workflowUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
        await watcher.locator('a[href*="/actions/runs/"]').first().waitFor({ timeout: 10_000 }).catch(() => {});
        runId = [...(await this.runIds(watcher))].find((id) => !before.has(id)) ?? '';
        if (!runId) await watcher.waitForTimeout(10_000);
      }
    } finally {
      await watcher.close().catch(() => {});
    }
    if (!runId) {
      throw new Error(`No new run of ${workflowUrl} was started within the waiting time. Run the test again when you are ready.`);
    }
    console.log(`Thanks - your run started.`);
    const runUrl = `${this.repoUrl}/actions/runs/${runId}`;
    this.workflowPageOf.set(runUrl, workflowUrl);
    return runUrl;
  }

  /**
   * Status of a run from the workflow's run list. Each run is a list item labelled e.g.
   * "completed successfully: Run 40 of ...", "failed: Run 41 of ...", "in progress: ...".
   */
  private async statusFromRunList(runId: string): Promise<string> {
    const item = this.page.getByRole('listitem').filter({ has: this.page.locator(`a[href*="/actions/runs/${runId}"]`) }).first();
    if (!(await item.isVisible({ timeout: 10_000 }).catch(() => false))) return '';
    // The status is in the item's own label, or only on its status icon (aria-label / title / tooltip).
    const label = (
      (await item
        .evaluate((el) =>
          [el.getAttribute('aria-label') ?? '', ...[...el.querySelectorAll('[aria-label], [title], [role="tooltip"]')].map(
            (e) => e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent || '',
          )].join(' | '),
        )
        .catch(() => '')) || (await item.innerText().catch(() => ''))
    ).toLowerCase();
    if (/completed successfully|^success/.test(label)) return 'Success';
    if (/startup failure/.test(label)) return 'Startup failure';
    if (/timed out/.test(label)) return 'Timed out';
    if (/cancel/.test(label)) return 'Cancelled';
    if (/skipped/.test(label)) return 'Skipped';
    if (/fail/.test(label)) return 'Failure';
    if (/in progress|running/.test(label)) return 'In progress';
    if (/queued/.test(label)) return 'Queued';
    if (/waiting|pending|requested/.test(label)) return 'Waiting';
    return '';
  }

  /**
   * Status from GitHub's REST API (public repos need no sign-in): independent of the page layout.
   * '' when the API can't be used (private repo, rate limit, network) - the page is read instead.
   */
  private async statusFromApi(runId: string): Promise<string> {
    const res = await this.page
      .context()
      .request.get(`https://api.github.com/repos/${this.repo}/actions/runs/${runId}`, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        timeout: 15_000,
      })
      .catch(() => null);
    if (!res || !res.ok()) return '';
    const run = (await res.json().catch(() => ({}))) as { status?: string; conclusion?: string | null };
    if (run.status !== 'completed') {
      return run.status === 'in_progress' ? 'In progress' : run.status === 'queued' ? 'Queued' : run.status ? 'Waiting' : '';
    }
    const byConclusion: Record<string, string> = {
      success: 'Success',
      failure: 'Failure',
      cancelled: 'Cancelled',
      skipped: 'Skipped',
      timed_out: 'Timed out',
      startup_failure: 'Startup failure',
      neutral: 'Success',
      stale: 'Cancelled',
      action_required: 'Failure',
    };
    return byConclusion[run.conclusion ?? ''] ?? 'Failure';
  }

  /** Status from the run page text ("Status  Success"); fallback for older GitHub layouts. */
  private async statusFromRunPage(runUrl: string): Promise<string> {
    const states = ['Success', 'Failure', 'Cancelled', 'Skipped', 'Timed out', 'Startup failure', 'In progress', 'Queued', 'Waiting', 'Pending', 'Requested'];
    const statusRe = new RegExp(`Status\\s*\\n?\\s*(${states.map(escapeRe).join('|')})`, 'i');
    await this.page.goto(runUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    const text = await this.page.locator('body').innerText().catch(() => '');
    return text.match(statusRe)?.[1] ?? '';
  }

  /** Checks every 30 s until the run finishes; returns Success / Failure / Cancelled ... */
  async waitForRun(runUrl: string, timeoutMs: number): Promise<string> {
    const finished = /^(Success|Failure|Cancelled|Skipped|Timed out|Startup failure)$/i;
    const runId = runUrl.match(/\/runs\/(\d+)/)?.[1] ?? '';
    const workflowUrl = this.workflowPageOf.get(runUrl);
    const deadline = Date.now() + timeoutMs;
    let last = '';
    console.log(`  Following ${runUrl} (checks every 30 s)`);
    while (Date.now() < deadline) {
      let status = await this.statusFromApi(runId);
      if (!status && workflowUrl) {
        await this.goto(workflowUrl);
        status = await this.statusFromRunList(runId);
      }
      if (!status) status = await this.statusFromRunPage(runUrl);
      if (status && status !== last) {
        console.log(`  ${new Date().toLocaleTimeString()}  run status: ${status}`);
        last = status;
      }
      if (finished.test(status)) {
        await this.page.goto(runUrl, { waitUntil: 'domcontentloaded' }).catch(() => {}); // leave the run open for the report
        return status;
      }
      await this.page.waitForTimeout(30_000);
    }
    throw new Error(`Run did not finish within ${Math.round(timeoutMs / 60_000)} min (last status: ${last || 'unknown'}): ${runUrl}`);
  }
}
