# :satellite: Echo A2A Protocol

**Agent-to-Agent communication hub for the ECHO OMEGA PRIME fleet**

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![Hono](https://img.shields.io/badge/Hono-v4.6-E36002?logo=hono&logoColor=white)](https://hono.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Protocol](https://img.shields.io/badge/Protocol-echo--a2a%2F1.0-blueviolet)](#protocol-specification)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Live:** [echo-a2a-protocol.bmcii1976.workers.dev](https://echo-a2a-protocol.bmcii1976.workers.dev)

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Protocol Specification](#protocol-specification)
- [Agent Registration and Discovery](#agent-registration-and-discovery)
- [Task Delegation Flow](#task-delegation-flow)
- [Task Broadcast (Fan-Out)](#task-broadcast-fan-out)
- [API Reference](#api-reference)
  - [Discovery Endpoints](#discovery-endpoints)
  - [Agent Management](#agent-management)
  - [Task Delegation](#task-delegation)
  - [Task Management](#task-management)
  - [System Endpoints](#system-endpoints)
- [Pre-Seeded Agents](#pre-seeded-agents)
- [Infrastructure](#infrastructure)
- [Project Structure](#project-structure)
- [Deployment](#deployment)
- [Development](#development)
- [License](#license)

---

## Overview

The Echo A2A Protocol implements a standardized **Agent-to-Agent communication layer** inspired by [Google's A2A protocol](https://google.github.io/A2A/) for inter-agent discovery and task delegation. It serves as the central nervous system of the ECHO OMEGA PRIME fleet, allowing any agent -- whether a Cloudflare Worker, a Claude Code instance, or a local service -- to:

1. **Register** its capabilities for discovery by other agents.
2. **Discover** which agents can handle a given task based on capability matching.
3. **Delegate** a task to the single best-matching agent.
4. **Broadcast** a task to all matching agents simultaneously and aggregate results.
5. **Report** results back for tracking and audit.

All state is persisted in Cloudflare D1 (tasks, delegations) and KV (agent registry with TTL-based liveness), ensuring durability and zero-infrastructure operation.

---

## Architecture

```mermaid
flowchart TB
    subgraph Clients["Callers (any agent or orchestrator)"]
        CC["Claude Code Instance"]
        WK["Cloudflare Worker"]
        LS["Local Service"]
    end

    subgraph A2A["Echo A2A Protocol Worker"]
        direction TB
        DC["/.well-known/agent.json\nAgent Card (Discovery)"]
        REG["/agents/register\nAgent Registration"]
        DEL["/tasks/delegate\nSingle Delegation"]
        BRD["/tasks/broadcast\nFan-Out Broadcast"]
        RES["/tasks/:id/result\nResult Reporting"]
        KV[("KV: AGENT_REGISTRY\nAgent Index + TTL")]
        D1[("D1: echo-a2a-protocol\ntasks + delegations")]
    end

    subgraph Fleet["Registered Agents"]
        EC["Echo Engine Cloud\n52 domains"]
        CH["Echo Chat\n14 personalities"]
        ER["Echo Engine Runtime\n674 engines, 30K doctrines"]
        SB["Echo Shared Brain\nD1+KV+R2+Vectorize"]
        KF["Echo Knowledge Forge\n5,387 docs"]
        BO["Echo Build Orchestrator\nBuild pipeline"]
        FX["Forge-X Cloud\nEngine builder"]
    end

    CC -->|"POST /tasks/delegate"| DEL
    WK -->|"POST /tasks/broadcast"| BRD
    LS -->|"GET /.well-known/agent.json"| DC

    REG -->|"PUT agent:{id}"| KV
    DEL -->|"Match capabilities"| KV
    DEL -->|"Record task"| D1
    BRD -->|"Match capabilities"| KV
    BRD -->|"Record task"| D1

    DEL -->|"Service Binding\n(zero-latency)"| EC
    DEL -->|"Service Binding"| CH
    DEL -->|"Service Binding"| ER
    DEL -->|"Service Binding"| SB
    DEL -->|"HTTP fallback"| KF
    BRD -->|"HTTP fallback"| BO
    BRD -->|"HTTP fallback"| FX

    EC -->|"POST /tasks/:id/result"| RES
    CH -->|"POST /tasks/:id/result"| RES
    RES -->|"Update"| D1

    style A2A fill:#1a1a2e,stroke:#e94560,stroke-width:2px,color:#eee
    style Fleet fill:#0f3460,stroke:#16213e,stroke-width:2px,color:#eee
    style Clients fill:#533483,stroke:#16213e,stroke-width:2px,color:#eee
```

### Capability Matching Algorithm

When a task arrives with `required_capabilities`, the protocol:

1. Loads all online agents from KV.
2. Computes the **intersection** of each agent's `capabilities[]` with the task's `required_capabilities[]`.
3. Scores each agent: `match_score = |intersection| / |required_capabilities|`.
4. Ranks agents by score descending (ties broken by number of matched capabilities).
5. For **delegation**, the top-ranked agent receives the task.
6. For **broadcast**, every agent with `match_score > 0` receives the task in parallel.

```mermaid
sequenceDiagram
    participant C as Caller
    participant A as A2A Protocol
    participant KV as KV Registry
    participant D1 as D1 Database
    participant Agent as Best Agent

    C->>A: POST /tasks/delegate
    A->>KV: Load online agents
    KV-->>A: Agent list + capabilities
    A->>A: Capability intersection scoring
    A->>D1: INSERT task (status: delegated)
    A->>D1: INSERT delegation record
    A->>Agent: POST /a2a/task (service binding or HTTP)
    Agent-->>A: Response
    A->>D1: UPDATE task + delegation (completed/failed)
    A-->>C: Task result + match details
```

---

## Protocol Specification

| Property | Value |
|---|---|
| **Protocol ID** | `echo-a2a/1.0` |
| **Discovery** | `GET /.well-known/agent.json` |
| **Transport** | HTTPS (external) or Cloudflare Service Bindings (internal, zero-latency) |
| **Auth Headers** | `X-Echo-API-Key`, `X-Agent-ID` (optional) |
| **Task Headers** | `X-A2A-Task-ID`, `X-A2A-Source` |
| **Agent TTL** | 3,600 seconds (1 hour) -- agents must re-register to stay discoverable |
| **Seed Agent TTL** | 86,400 seconds (24 hours) -- pre-seeded fleet agents |
| **Priority Levels** | `low`, `normal`, `high`, `critical` |
| **Default Timeout** | 30,000 ms |

### Core Concepts

| Concept | Description |
|---|---|
| **Agent** | An autonomous worker (Cloudflare Worker, Claude Code instance, or local service) that registers capabilities and can receive tasks. |
| **Capability** | A named ability an agent possesses (e.g., `engine_query`, `memory_store`, `conversation`). |
| **Task** | A unit of work delegated to an agent. Contains a description, required capabilities, priority, optional context, and a timeout. |
| **Delegation** | A record of a task being assigned to a specific agent, with full status tracking. |
| **Broadcast** | A fan-out task sent to ALL matching agents simultaneously, with aggregated results. |
| **Agent Card** | A discovery document at `/.well-known/agent.json` describing the protocol hub and all registered agents (per the A2A specification). |

---

## Agent Registration and Discovery

### Registering an Agent

Any service that wants to participate in the A2A fleet registers itself by posting its `agent_id`, `name`, `endpoint`, and `capabilities`:

```bash
curl -s -X POST "https://echo-a2a-protocol.bmcii1976.workers.dev/agents/register" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "my-custom-agent",
    "name": "My Custom Agent",
    "endpoint": "https://my-agent.example.com",
    "capabilities": ["text_analysis", "summarization"],
    "skills": ["long_form_extraction", "multi_language"],
    "status": "online",
    "metadata": { "version": "2.0" }
  }'
```

**Response:**

```json
{
  "registered": true,
  "agent_id": "my-custom-agent",
  "ttl_seconds": 3600,
  "message": "Agent 'My Custom Agent' registered. Must re-register within 3600s to stay active."
}
```

Registrations are stored in KV with a 1-hour TTL. If an agent fails to re-register, it is automatically evicted from the registry and will no longer receive delegated tasks.

### Discovering Agents

Other agents or orchestrators discover available agents through two mechanisms:

1. **Agent Card** (standard A2A discovery): `GET /.well-known/agent.json`
2. **Agent List** (filterable): `GET /agents?capability=engine_query&status=online`

---

## Task Delegation Flow

Delegation sends a task to the **single best-matching agent**:

```mermaid
flowchart LR
    A["1. Caller submits task\nwith required_capabilities"] --> B["2. A2A matches agents\nby capability score"]
    B --> C["3. Top agent selected\n(highest match_score)"]
    C --> D["4. Task forwarded\n(service binding or HTTP)"]
    D --> E["5. Agent executes\nand returns result"]
    E --> F["6. Result stored in D1\nand returned to caller"]
```

**Service Bindings vs. HTTP:**
For four core agents (`echo-shared-brain`, `echo-engine-cloud`, `echo-chat`, `echo-engine-runtime`), tasks are forwarded via Cloudflare Service Bindings -- zero-latency intra-network calls that never leave Cloudflare's edge. All other agents receive tasks via standard HTTPS.

---

## Task Broadcast (Fan-Out)

Broadcast sends a task to **all matching agents** simultaneously using `Promise.allSettled`:

```mermaid
flowchart TB
    C["Caller: POST /tasks/broadcast"] --> A["A2A Protocol"]
    A --> M{"Match all agents\nwith score > 0"}
    M --> A1["Agent 1"]
    M --> A2["Agent 2"]
    M --> A3["Agent 3"]
    M --> AN["Agent N"]
    A1 --> R["Aggregate Results"]
    A2 --> R
    A3 --> R
    AN --> R
    R --> S{"All completed?"}
    S -->|Yes| SC["Status: completed"]
    S -->|Some| SP["Status: partial"]
    S -->|None| SF["Status: failed"]
```

The overall broadcast status is determined by aggregating individual agent results:
- **completed** -- all agents succeeded.
- **partial** -- at least one agent succeeded, at least one failed.
- **failed** -- all agents failed.

---

## API Reference

**Base URL:** `https://echo-a2a-protocol.bmcii1976.workers.dev`

### Discovery Endpoints

#### `GET /`

Root endpoint. Returns the protocol summary and available endpoint paths.

```bash
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/"
```

```json
{
  "name": "ECHO A2A Protocol",
  "version": "1.0.0",
  "status": "operational",
  "endpoints": {
    "agent_card": "/.well-known/agent.json",
    "agents": "/agents",
    "delegate": "/tasks/delegate",
    "broadcast": "/tasks/broadcast",
    "tasks": "/tasks",
    "health": "/health",
    "protocol": "/protocol"
  },
  "documentation": "GET /protocol for full A2A protocol specification"
}
```

---

#### `GET /.well-known/agent.json`

The standard A2A Agent Card discovery endpoint. Returns the protocol hub description, capabilities, skills (with JSON Schema input definitions), and a list of all currently registered agents.

```bash
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/.well-known/agent.json"
```

```json
{
  "name": "ECHO A2A Protocol",
  "description": "Agent-to-Agent communication hub for the ECHO OMEGA PRIME fleet...",
  "url": "https://echo-a2a-protocol.bmcii1976.workers.dev",
  "version": "1.0.0",
  "protocol": "echo-a2a/1.0",
  "capabilities": [
    {
      "id": "agent_discovery",
      "name": "Agent Discovery",
      "description": "Discover registered agents and their capabilities"
    },
    {
      "id": "task_delegation",
      "name": "Task Delegation",
      "description": "Delegate tasks to the best-matching agent by capability"
    },
    {
      "id": "task_broadcast",
      "name": "Task Broadcast",
      "description": "Fan-out tasks to all matching agents simultaneously"
    },
    {
      "id": "result_aggregation",
      "name": "Result Aggregation",
      "description": "Collect and aggregate results from delegated tasks"
    },
    {
      "id": "agent_health",
      "name": "Agent Health Monitoring",
      "description": "Track agent liveness via TTL-based registration"
    }
  ],
  "skills": [
    {
      "id": "delegate_task",
      "name": "Delegate Task",
      "description": "Send a task to the best-matching agent",
      "input_schema": {
        "type": "object",
        "properties": {
          "task": { "type": "string" },
          "required_capabilities": { "type": "array", "items": { "type": "string" } },
          "priority": { "type": "string", "enum": ["low", "normal", "high", "critical"] },
          "timeout_ms": { "type": "number" },
          "context": { "type": "object" }
        },
        "required": ["task", "required_capabilities"]
      }
    }
  ],
  "agents": [
    {
      "agent_id": "echo-engine-cloud",
      "name": "Echo Engine Cloud",
      "status": "online",
      "capabilities": ["engine_query", "domain_analysis", "report_generation", "case_model"],
      "endpoint": "https://echo-engine-cloud.bmcii1976.workers.dev"
    }
  ]
}
```

---

### Agent Management

#### `POST /agents/register`

Register a new agent or re-register an existing one (refreshes TTL).

**Request Body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `agent_id` | `string` | Yes | Unique identifier for the agent |
| `name` | `string` | Yes | Human-readable agent name |
| `endpoint` | `string` | Yes | Base URL where the agent receives tasks |
| `capabilities` | `string[]` | Yes | List of named capabilities |
| `skills` | `string[]` | No | Detailed skill descriptions |
| `status` | `"online" \| "offline"` | No | Agent status (default: `"online"`) |
| `metadata` | `object` | No | Arbitrary metadata |

```bash
curl -s -X POST "https://echo-a2a-protocol.bmcii1976.workers.dev/agents/register" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "echo-sentiment-analyzer",
    "name": "Echo Sentiment Analyzer",
    "endpoint": "https://echo-sentiment.bmcii1976.workers.dev",
    "capabilities": ["sentiment_analysis", "text_classification", "emotion_detection"],
    "skills": ["multi_language", "real_time_streaming"],
    "status": "online",
    "metadata": { "models": ["bert-base", "roberta-large"], "languages": 12 }
  }'
```

**Response:**

```json
{
  "registered": true,
  "agent_id": "echo-sentiment-analyzer",
  "ttl_seconds": 3600,
  "message": "Agent 'Echo Sentiment Analyzer' registered. Must re-register within 3600s to stay active."
}
```

---

#### `GET /agents`

List all registered agents. Supports filtering by capability and status.

**Query Parameters:**

| Parameter | Type | Description |
|---|---|---|
| `capability` | `string` | Filter to agents that have this capability |
| `status` | `"online" \| "offline"` | Filter by agent status |

```bash
# All agents
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/agents"

# Only agents capable of engine queries
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/agents?capability=engine_query"

# Only online agents
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/agents?status=online"
```

**Response:**

```json
{
  "agents": [
    {
      "agent_id": "echo-engine-cloud",
      "name": "Echo Engine Cloud",
      "endpoint": "https://echo-engine-cloud.bmcii1976.workers.dev",
      "capabilities": ["engine_query", "domain_analysis", "report_generation", "case_model"],
      "skills": ["multi_domain_routing", "stripe_billing", "adversarial_eval"],
      "status": "online",
      "metadata": { "domains": 52, "tier": "production" },
      "registered_at": "2026-02-25T04:30:00.000Z",
      "last_heartbeat": "2026-02-25T04:30:00.000Z"
    }
  ],
  "total": 7,
  "filters": { "capability": null, "status": null }
}
```

---

#### `GET /agents/:id`

Get detailed information about a specific agent.

```bash
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/agents/echo-chat"
```

**Response:**

```json
{
  "agent_id": "echo-chat",
  "name": "Echo Chat",
  "endpoint": "https://echo-chat.bmcii1976.workers.dev",
  "capabilities": ["conversation", "personality", "memory", "tts", "swarm"],
  "skills": ["14_personalities", "12_layer_prompt", "doctrine_injection", "voice_synthesis"],
  "status": "online",
  "metadata": { "personalities": 14, "endpoints": 20 },
  "registered_at": "2026-02-25T04:30:00.000Z",
  "last_heartbeat": "2026-02-25T04:30:00.000Z"
}
```

**404 Response (agent not found):**

```json
{
  "error": "Agent 'nonexistent-agent' not found"
}
```

---

### Task Delegation

#### `POST /tasks/delegate`

Delegate a task to the single best-matching agent based on capability intersection scoring.

**Request Body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `task` | `string` | Yes | Description of the task to perform |
| `required_capabilities` | `string[]` | Yes | Capabilities the handling agent must have |
| `priority` | `"low" \| "normal" \| "high" \| "critical"` | No | Task priority (default: `"normal"`) |
| `timeout_ms` | `number` | No | Max wait time in ms (default: `30000`) |
| `context` | `object` | No | Additional context passed to the agent |

```bash
curl -s -X POST "https://echo-a2a-protocol.bmcii1976.workers.dev/tasks/delegate" \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Analyze the tax implications of a Section 1031 like-kind exchange involving oil and gas royalties",
    "required_capabilities": ["engine_query", "domain_analysis"],
    "priority": "high",
    "timeout_ms": 15000,
    "context": {
      "domain": "tax",
      "jurisdiction": "federal",
      "complexity": "advanced"
    }
  }'
```

**Response (success):**

```json
{
  "task_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "delegated_to": {
    "agent_id": "echo-engine-cloud",
    "name": "Echo Engine Cloud",
    "endpoint": "https://echo-engine-cloud.bmcii1976.workers.dev",
    "match_score": 1.0,
    "matched_capabilities": ["engine_query", "domain_analysis"]
  },
  "status": "completed",
  "execution_time_ms": 1247,
  "result": { "...agent response..." },
  "all_candidates": [
    { "agent_id": "echo-engine-cloud", "match_score": 1.0, "matched": ["engine_query", "domain_analysis"] },
    { "agent_id": "echo-engine-runtime", "match_score": 0.5, "matched": ["domain_routing"] }
  ]
}
```

**Response (no matching agents):**

```json
{
  "error": "No agents match the required capabilities",
  "required": ["quantum_computing", "teleportation"],
  "suggestion": "Register an agent with these capabilities or broaden the requirement"
}
```

---

#### `POST /tasks/broadcast`

Fan-out a task to all agents matching the required capabilities. All matching agents receive the task in parallel via `Promise.allSettled`.

**Request Body:** Same schema as `/tasks/delegate`.

```bash
curl -s -X POST "https://echo-a2a-protocol.bmcii1976.workers.dev/tasks/broadcast" \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Search for any references to mineral rights transfer in Reeves County, TX",
    "required_capabilities": ["doctrine_search"],
    "priority": "normal",
    "timeout_ms": 20000
  }'
```

**Response:**

```json
{
  "task_id": "f1e2d3c4-b5a6-7890-fedc-ba0987654321",
  "broadcast_to": 2,
  "completed": 2,
  "failed": 0,
  "status": "completed",
  "results": [
    {
      "agent_id": "echo-engine-runtime",
      "name": "Echo Engine Runtime",
      "match_score": 1.0,
      "matched_capabilities": ["doctrine_search"],
      "status": "completed",
      "execution_time_ms": 892,
      "result": { "...doctrines found..." }
    },
    {
      "agent_id": "echo-engine-cloud",
      "name": "Echo Engine Cloud",
      "match_score": 0.5,
      "matched_capabilities": ["domain_routing"],
      "status": "completed",
      "execution_time_ms": 1103,
      "result": { "...domain analysis..." }
    }
  ]
}
```

---

### Task Management

#### `GET /tasks`

List recent tasks with optional filtering and pagination.

**Query Parameters:**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `status` | `string` | (all) | Filter by status: `pending`, `delegated`, `completed`, `failed`, `partial`, `broadcast` |
| `limit` | `number` | `50` | Maximum results to return |
| `offset` | `number` | `0` | Pagination offset |

```bash
# Recent 10 completed tasks
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/tasks?status=completed&limit=10"

# All tasks (default limit 50)
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/tasks"
```

**Response:**

```json
{
  "tasks": [
    {
      "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "task": "Analyze the tax implications of a Section 1031 exchange",
      "required_capabilities": ["engine_query", "domain_analysis"],
      "priority": "high",
      "delegated_to": "echo-engine-cloud",
      "status": "completed",
      "result": { "..." },
      "created_at": "2026-02-25T04:35:00.000Z",
      "completed_at": "2026-02-25T04:35:01.247Z",
      "execution_time_ms": 1247,
      "context": { "domain": "tax" }
    }
  ],
  "total": 142,
  "limit": 50,
  "offset": 0
}
```

---

#### `GET /tasks/:id`

Get full details for a specific task including all delegation records.

```bash
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/tasks/a1b2c3d4-e5f6-7890-abcd-ef1234567890"
```

**Response:**

```json
{
  "task": {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "task": "Analyze the tax implications of a Section 1031 exchange",
    "required_capabilities": ["engine_query", "domain_analysis"],
    "priority": "high",
    "delegated_to": "echo-engine-cloud",
    "status": "completed",
    "result": { "..." },
    "created_at": "2026-02-25T04:35:00.000Z",
    "completed_at": "2026-02-25T04:35:01.247Z",
    "execution_time_ms": 1247,
    "context": { "domain": "tax" }
  },
  "delegations": [
    {
      "id": 1,
      "task_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "agent_id": "echo-engine-cloud",
      "status": "completed",
      "result": { "..." },
      "created_at": "2026-02-25T04:35:00.000Z",
      "completed_at": "2026-02-25T04:35:01.247Z"
    }
  ]
}
```

---

#### `POST /tasks/:id/result`

Agents call this endpoint to report task completion. For single-delegation tasks, the parent task is updated immediately. For broadcast tasks, the system waits until all delegations report before computing the aggregate status.

**Request Body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `agent_id` | `string` | Yes | ID of the reporting agent |
| `result` | `any` | Yes | Task result payload |
| `status` | `"completed" \| "failed" \| "partial"` | Yes | Execution outcome |
| `execution_time_ms` | `number` | Yes | How long the agent took in milliseconds |

```bash
curl -s -X POST "https://echo-a2a-protocol.bmcii1976.workers.dev/tasks/a1b2c3d4-e5f6-7890-abcd-ef1234567890/result" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "echo-engine-cloud",
    "result": { "analysis": "Section 1031 applies...", "confidence": 0.95 },
    "status": "completed",
    "execution_time_ms": 1247
  }'
```

**Response:**

```json
{
  "accepted": true,
  "task_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "agent_id": "echo-engine-cloud",
  "status": "completed"
}
```

---

### System Endpoints

#### `GET /health`

Health check with agent census and task statistics.

```bash
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/health"
```

**Response:**

```json
{
  "status": "healthy",
  "uptime_check": "ok",
  "agents": {
    "total": 7,
    "online": 7,
    "offline": 0
  },
  "tasks": {
    "total": 142,
    "pending": 3,
    "completed": 131,
    "failed": 8
  },
  "version": "1.0.0",
  "timestamp": "2026-02-25T04:40:00.000Z"
}
```

Health status is derived from agent availability:
- **healthy** -- at least one agent is online.
- **degraded** -- no agents are online.

---

#### `GET /protocol`

Returns the full A2A protocol specification as structured JSON, including concept definitions, endpoint documentation, capability matching algorithm, agent lifecycle, priority levels, service binding details, and the list of pre-seeded agents.

```bash
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/protocol"
```

---

## Pre-Seeded Agents

The following agents are automatically registered on first request. They receive a 24-hour TTL (vs. 1 hour for dynamically registered agents):

| Agent ID | Name | Capabilities | Endpoint |
|---|---|---|---|
| `echo-engine-cloud` | Echo Engine Cloud | `engine_query`, `domain_analysis`, `report_generation`, `case_model` | `echo-engine-cloud.bmcii1976.workers.dev` |
| `echo-chat` | Echo Chat | `conversation`, `personality`, `memory`, `tts`, `swarm` | `echo-chat.bmcii1976.workers.dev` |
| `echo-engine-runtime` | Echo Engine Runtime | `doctrine_search`, `engine_list`, `domain_routing` | `echo-engine-runtime.bmcii1976.workers.dev` |
| `echo-shared-brain` | Echo Shared Brain | `memory_store`, `memory_search`, `context`, `heartbeat` | `echo-shared-brain.bmcii1976.workers.dev` |
| `echo-knowledge-forge` | Echo Knowledge Forge | `document_store`, `document_search`, `knowledge_graph` | `echo-knowledge-forge.bmcii1976.workers.dev` |
| `echo-build-orchestrator` | Echo Build Orchestrator | `build_trigger`, `engine_status`, `phase_management` | `echo-build-orchestrator.bmcii1976.workers.dev` |
| `forge-x-cloud` | Forge-X Cloud | `engine_build`, `code_generation`, `quality_gates` | `forge-x-cloud.bmcii1976.workers.dev` |

---

## Infrastructure

### Cloudflare Bindings

| Binding | Type | Name / ID | Purpose |
|---|---|---|---|
| `DB` | D1 Database | `echo-a2a-protocol` (`5ad0d16b-ba42-451a-ae43-5ae0e6814f00`) | Task and delegation persistence |
| `AGENT_REGISTRY` | KV Namespace | `4e059eb1d489493bae4e9fb6afceecfc` | Agent registry with TTL-based expiration |
| `SHARED_BRAIN` | Service Binding | `echo-shared-brain` | Zero-latency forwarding to Shared Brain |
| `ENGINE_CLOUD` | Service Binding | `echo-engine-cloud` | Zero-latency forwarding to Engine Cloud |
| `ECHO_CHAT` | Service Binding | `echo-chat` | Zero-latency forwarding to Echo Chat |
| `ENGINE_RUNTIME` | Service Binding | `echo-engine-runtime` | Zero-latency forwarding to Engine Runtime |

### D1 Schema

**`tasks`** -- Tracks every delegated or broadcast task.

| Column | Type | Description |
|---|---|---|
| `id` | `TEXT PRIMARY KEY` | UUID task identifier |
| `task` | `TEXT NOT NULL` | Task description |
| `required_capabilities` | `TEXT` | JSON array of required capabilities |
| `priority` | `TEXT` | `low`, `normal`, `high`, or `critical` |
| `delegated_to` | `TEXT` | Agent ID (or comma-separated for broadcasts) |
| `status` | `TEXT` | `pending`, `delegated`, `running`, `completed`, `failed`, `partial`, `broadcast` |
| `result` | `TEXT` | JSON result payload |
| `created_at` | `TEXT` | ISO-8601 creation timestamp |
| `completed_at` | `TEXT` | ISO-8601 completion timestamp |
| `execution_time_ms` | `INTEGER` | Execution duration in milliseconds |
| `context` | `TEXT` | JSON context object |

**`delegations`** -- Tracks individual agent assignments per task.

| Column | Type | Description |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY` | Auto-incrementing ID |
| `task_id` | `TEXT NOT NULL` | Foreign key to `tasks.id` |
| `agent_id` | `TEXT NOT NULL` | Agent that received the delegation |
| `status` | `TEXT` | `pending`, `running`, `completed`, `failed`, `partial` |
| `result` | `TEXT` | JSON result from the agent |
| `created_at` | `TEXT` | ISO-8601 creation timestamp |
| `completed_at` | `TEXT` | ISO-8601 completion timestamp |

**Indexes:** `idx_tasks_status`, `idx_tasks_priority`, `idx_tasks_created`, `idx_delegations_task`, `idx_delegations_agent`, `idx_delegations_status`

### Environment Variables

| Variable | Description |
|---|---|
| `ENVIRONMENT` | Deployment environment (`production`) |

---

## Project Structure

```
echo-a2a-protocol/
  src/
    index.ts          # Hono application — all routes, helpers, seed agents (1,159 lines)
    types.ts          # TypeScript interfaces for all domain types (140 lines)
  schema.sql          # D1 database schema (tasks + delegations + indexes)
  wrangler.toml       # Cloudflare Worker configuration (D1, KV, service bindings)
  package.json        # Dependencies (hono, wrangler, TypeScript)
  tsconfig.json       # TypeScript strict mode, ES2022, Hono JSX
  README.md           # This file
```

---

## Deployment

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) (`npm i -g wrangler`)
- Cloudflare account with Workers, D1, and KV access
- Authenticated Wrangler session (`wrangler login`)

### Initial Setup

```bash
# Clone the repository
git clone https://github.com/bobmcwilliams4/echo-a2a-protocol.git
cd echo-a2a-protocol

# Install dependencies
npm install

# Initialize the D1 database schema
npm run schema
# Equivalent to: wrangler d1 execute echo-a2a-protocol --remote --file=schema.sql
```

### Deploy

```bash
# Deploy to Cloudflare Workers
npm run deploy
# Equivalent to: wrangler deploy

# Verify
curl -s "https://echo-a2a-protocol.bmcii1976.workers.dev/health" | jq
```

### Local Development

```bash
# Start local dev server with D1 + KV emulation
npm run dev
# Equivalent to: wrangler dev

# Test locally
curl -s "http://localhost:8787/health" | jq
```

---

## Development

### Adding a New Pre-Seeded Agent

Add an entry to the `SEED_AGENTS` array in `src/index.ts`:

```typescript
{
  agent_id: "echo-new-agent",
  name: "Echo New Agent",
  endpoint: "https://echo-new-agent.bmcii1976.workers.dev",
  capabilities: ["capability_a", "capability_b"],
  skills: ["skill_x", "skill_y"],
  status: "online",
  metadata: { version: "1.0" },
}
```

### Adding a Service Binding

For zero-latency intra-Cloudflare forwarding, add the binding in `wrangler.toml`:

```toml
[[services]]
binding = "NEW_AGENT"
service = "echo-new-agent"
```

Then update the `Env` interface in `src/types.ts` and the `getServiceBinding` function in `src/index.ts`.

### Implementing A2A on an Agent

Any agent that wants to receive delegated tasks should implement a `POST /a2a/task` endpoint:

```typescript
// On the receiving agent
app.post("/a2a/task", async (c) => {
  const { a2a_task_id, task, context, source, timestamp } = await c.req.json();

  // Process the task...
  const result = await processTask(task, context);

  // Optionally report back
  await fetch(`https://echo-a2a-protocol.bmcii1976.workers.dev/tasks/${a2a_task_id}/result`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agent_id: "my-agent-id",
      result,
      status: "completed",
      execution_time_ms: Date.now() - new Date(timestamp).getTime(),
    }),
  });

  return c.json(result);
});
```

---

## License

MIT License

Copyright (c) 2026 Echo Prime Technologies

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
