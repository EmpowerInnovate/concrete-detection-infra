# DigitalOcean DOKS Infrastructure for Crack Detection

This Terraform configuration sets up a DigitalOcean Kubernetes (DOKS) cluster with an autoscaling node pool for the Crack Detection application.

## Architecture

- **DOKS cluster** (`var.cluster_name`) on the latest Kubernetes version available in the region.
- **Region:** `var.region`, default `nyc1` (`nyc3` and `sfo3` often have no capacity for new clusters). The region is ignored on later applies, so a cluster the pipeline moved to a fallback region is never replaced.
- **Node pool** `default-pool`: `s-2vcpu-4gb` nodes (`node_size`), **autoscaling 1–5 nodes** (`min_nodes`, `max_nodes`).
- **Remote state:** a DigitalOcean Spaces bucket (S3 compatible), one state per cluster: `DO-cluster/<cluster_name>.tfstate`.

## Prerequisites

1. A **DigitalOcean account** with billing set up.
2. An **API token** with read and write scope (control panel → **API → Tokens**).
3. A **Spaces access key and secret** with full access (control panel → **Spaces Object Storage → Access Keys**).

There is no setup workflow. The deploy workflow finds a `terraform-crack-detection*` bucket the Spaces key can see (in any Spaces region) or creates one.

## Pipeline

**Deploy DigitalOcean (DOKS) Cluster** ([`.github/workflows/deploy-digitalocean-cluster.yaml`](../.github/workflows/deploy-digitalocean-cluster.yaml)): Actions → Deploy DigitalOcean (DOKS) Cluster → Run workflow.

| Input | What |
| --- | --- |
| `action` | `apply` (create / update) or `destroy` |
| `cluster_name` | default `crack-detection-cluster` |
| `do_token` | API token |
| `do_access_key` / `do_secret_key` | Spaces key for the Terraform state |
| `do_cluster_region` | default `nyc1` |

- **No capacity:** if DigitalOcean answers "insufficient capacity", apply tries the next region in `nyc1 tor1 sfo3 ams3 fra1 lon1 blr1 sgp1 syd1`.
- **Destroy:** deletes the cluster's load balancers and block storage volumes first, then the cluster.
- **Registry errors:** `terraform init` is tried up to 4 times when the Terraform registry times out or answers 502/503.

## Manual Usage

```bash
export TF_VAR_digitalocean_token="<api token>"
export AWS_ACCESS_KEY_ID="<spaces access key>"
export AWS_SECRET_ACCESS_KEY="<spaces secret key>"

cat > backend.hcl <<'EOF'
bucket    = "<spaces bucket>"
key       = "DO-cluster/crack-detection-cluster.tfstate"
endpoints = { s3 = "https://<bucket region>.digitaloceanspaces.com" }
EOF
terraform init -backend-config=backend.hcl

terraform apply -var="cluster_name=crack-detection-cluster" -var="region=nyc1"

# Connect
doctl auth init -t "$TF_VAR_digitalocean_token"
doctl kubernetes cluster kubeconfig save crack-detection-cluster
kubectl get nodes

# Delete (remove LoadBalancer Services and PVCs first, or their load balancers and volumes stay)
terraform destroy -var="cluster_name=crack-detection-cluster"
```

## Outputs

- `kubeconfig` (sensitive), `cluster_endpoint`, `cluster_id`, `node_pool_id`
- `region`: the region the cluster was actually created in

## Automated with Playwright

The tests in [`e2e/`](../e2e/README.md) create the token and Spaces key in the control panel and start the pipeline (run from `e2e/`, after `npm run use <profile>` or with `PROFILE=<profile>` in front):

```bash
npm run digitalocean:all                   # API token -> Spaces key -> state bucket -> DOKS cluster
npm run digitalocean:credentials           # only the token, Spaces key and bucket; npm run digitalocean:cluster then creates the cluster
npm run digitalocean:cluster:destroy       # delete the DOKS cluster
npm run digitalocean:credentials:destroy   # then: delete the Spaces key and the token; the state bucket stays
```
