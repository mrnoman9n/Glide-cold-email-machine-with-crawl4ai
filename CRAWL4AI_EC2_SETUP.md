# Self-Hosting Crawl4AI on AWS EC2 (Docker)

GLIDE AI uses a self-hosted **Crawl4AI** Docker service over a private API endpoint for website mapping, subpage discovery, and Markdown extraction.

## 1. Start Crawl4AI on AWS EC2

On your EC2 instance (with Docker and Docker Compose v2 installed):

```bash
# Generate a strong private API token
export CRAWL4AI_API_TOKEN="$(openssl rand -hex 32)"
echo "CRAWL4AI_API_TOKEN=$CRAWL4AI_API_TOKEN"

# Same-EC2 deployment (binds to 127.0.0.1:11235)
docker compose -f docker-compose.crawl4ai.yml up -d
```

If GLIDE's Node.js backend runs on a **separate EC2 instance inside your VPC**:

```bash
# Bind to the EC2 instance's private VPC IP (never 0.0.0.0 on a public SG)
export CRAWL4AI_BIND_HOST="10.0.1.50"
export CRAWL4AI_API_TOKEN="your-generated-token"
docker compose -f docker-compose.crawl4ai.yml up -d
```

Ensure your AWS Security Group **blocks public inbound traffic on port 11235** (`0.0.0.0/0` must NOT be allowed) and only allows port `11235` from the GLIDE backend Security Group or private VPC CIDR.

## 2. Verify Crawl4AI Health & Crawl

```bash
curl -s http://127.0.0.1:11235/health

curl -s -X POST http://127.0.0.1:11235/crawl \
  -H "Authorization: Bearer $CRAWL4AI_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"urls":["https://example.com"]}'
```

## 3. Configure GLIDE AI

Set these in `.env` (or in **Settings -> Integrations & Sending Defaults**):

```env
CRAWL4AI_BASE_URL="http://127.0.0.1:11235"   # or http://<EC2_PRIVATE_IP>:11235
CRAWL4AI_API_TOKEN="your-generated-token"
```
