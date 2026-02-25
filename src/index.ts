// ============================================================================
// ECHO A2A Protocol Worker v1.0.0
// Agent-to-Agent communication protocol for the ECHO fleet system
//
// Provides standardized agent discovery, task delegation, and result
// aggregation across all ECHO workers and Claude Code instances.
// ============================================================================

import { Hono } from "hono";
import { cors } from "hono/cors";
import type {
  Env,
  Agent,
  AgentCard,
  AgentRegistrationRequest,
  TaskDelegationRequest,
  TaskBroadcastRequest,
  TaskResultSubmission,
  Task,
  Delegation,
  CapabilityMatch,
  HealthResponse,
} from "./types";

const app = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------------------
// CORS middleware — allow all origins for fleet interop
// ---------------------------------------------------------------------------
app.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Echo-API-Key", "X-Agent-ID"],
    maxAge: 86400,
  })
);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const VERSION = "1.0.0";
const AGENT_KV_PREFIX = "agent:";
const AGENT_INDEX_KEY = "agent_index";
const AGENT_TTL = 3600; // 1 hour — agents must re-register

// ---------------------------------------------------------------------------
// Pre-seeded ECHO agents — written to KV on first request if absent
// ---------------------------------------------------------------------------
const SEED_AGENTS: AgentRegistrationRequest[] = [
  {
    agent_id: "echo-engine-cloud",
    name: "Echo Engine Cloud",
    endpoint: "https://echo-engine-cloud.bmcii1976.workers.dev",
    capabilities: ["engine_query", "domain_analysis", "report_generation", "case_model"],
    skills: ["multi_domain_routing", "stripe_billing", "adversarial_eval"],
    status: "online",
    metadata: { domains: 52, tier: "production" },
  },
  {
    agent_id: "echo-chat",
    name: "Echo Chat",
    endpoint: "https://echo-chat.bmcii1976.workers.dev",
    capabilities: ["conversation", "personality", "memory", "tts", "swarm"],
    skills: ["14_personalities", "12_layer_prompt", "doctrine_injection", "voice_synthesis"],
    status: "online",
    metadata: { personalities: 14, endpoints: 20 },
  },
  {
    agent_id: "echo-engine-runtime",
    name: "Echo Engine Runtime",
    endpoint: "https://echo-engine-runtime.bmcii1976.workers.dev",
    capabilities: ["doctrine_search", "engine_list", "domain_routing"],
    skills: ["hybrid_search", "keyword_semantic", "vectorize_embeddings"],
    status: "online",
    metadata: { engines: 674, doctrines: 30626 },
  },
  {
    agent_id: "echo-shared-brain",
    name: "Echo Shared Brain",
    endpoint: "https://echo-shared-brain.bmcii1976.workers.dev",
    capabilities: ["memory_store", "memory_search", "context", "heartbeat"],
    skills: ["d1_storage", "kv_hot_cache", "r2_full_content", "vectorize_semantic"],
    status: "online",
    metadata: { storage: "D1+KV+R2+Vectorize" },
  },
  {
    agent_id: "echo-knowledge-forge",
    name: "Echo Knowledge Forge",
    endpoint: "https://echo-knowledge-forge.bmcii1976.workers.dev",
    capabilities: ["document_store", "document_search", "knowledge_graph"],
    skills: ["r2_ingest", "d1_indexing", "metadata_extraction"],
    status: "online",
    metadata: { documents: 5387 },
  },
  {
    agent_id: "echo-build-orchestrator",
    name: "Echo Build Orchestrator",
    endpoint: "https://echo-build-orchestrator.bmcii1976.workers.dev",
    capabilities: ["build_trigger", "engine_status", "phase_management"],
    skills: ["session_recovery", "quality_gates", "build_planning", "fleet_coordination"],
    status: "online",
    metadata: { max_concurrent: 10 },
  },
  {
    agent_id: "forge-x-cloud",
    name: "Forge-X Cloud",
    endpoint: "https://forge-x-cloud.bmcii1976.workers.dev",
    capabilities: ["engine_build", "code_generation", "quality_gates"],
    skills: ["tie_pattern", "dual_llm", "cron_build", "quarantine_review"],
    status: "online",
    metadata: { built: 1709, rate: "36/hr" },
  },
];

// ---------------------------------------------------------------------------
// Helper: ensure seed agents are in KV
// ---------------------------------------------------------------------------
async function ensureSeedAgents(kv: KVNamespace): Promise<void> {
  const indexRaw = await kv.get(AGENT_INDEX_KEY);
  if (indexRaw) {
    const existing: string[] = JSON.parse(indexRaw);
    if (existing.length >= SEED_AGENTS.length) return; // already seeded
  }

  const agentIds: string[] = [];

  for (const seed of SEED_AGENTS) {
    const key = `${AGENT_KV_PREFIX}${seed.agent_id}`;
    const existing = await kv.get(key);
    if (!existing) {
      const agent: Agent = {
        agent_id: seed.agent_id,
        name: seed.name,
        endpoint: seed.endpoint,
        capabilities: seed.capabilities,
        skills: seed.skills,
        status: seed.status,
        metadata: seed.metadata ?? {},
        registered_at: new Date().toISOString(),
        last_heartbeat: new Date().toISOString(),
      };
      await kv.put(key, JSON.stringify(agent), { expirationTtl: AGENT_TTL * 24 }); // seeds get 24h TTL
    }
    agentIds.push(seed.agent_id);
  }

  // Merge with any existing index
  const existingIndex: string[] = indexRaw ? JSON.parse(indexRaw) : [];
  const mergedIds = [...new Set([...existingIndex, ...agentIds])];
  await kv.put(AGENT_INDEX_KEY, JSON.stringify(mergedIds));
}

// ---------------------------------------------------------------------------
// Helper: get all agents from KV
// ---------------------------------------------------------------------------
async function getAllAgents(kv: KVNamespace): Promise<Agent[]> {
  const indexRaw = await kv.get(AGENT_INDEX_KEY);
  if (!indexRaw) return [];

  const agentIds: string[] = JSON.parse(indexRaw);
  const agents: Agent[] = [];

  for (const id of agentIds) {
    const raw = await kv.get(`${AGENT_KV_PREFIX}${id}`);
    if (raw) {
      agents.push(JSON.parse(raw) as Agent);
    }
  }

  return agents;
}

// ---------------------------------------------------------------------------
// Helper: get single agent from KV
// ---------------------------------------------------------------------------
async function getAgent(kv: KVNamespace, agentId: string): Promise<Agent | null> {
  const raw = await kv.get(`${AGENT_KV_PREFIX}${agentId}`);
  if (!raw) return null;
  return JSON.parse(raw) as Agent;
}

// ---------------------------------------------------------------------------
// Helper: match agents to required capabilities
// ---------------------------------------------------------------------------
async function matchAgents(
  kv: KVNamespace,
  requiredCapabilities: string[]
): Promise<CapabilityMatch[]> {
  const agents = await getAllAgents(kv);
  const matches: CapabilityMatch[] = [];

  for (const agent of agents) {
    if (agent.status !== "online") continue;

    const matched = requiredCapabilities.filter((cap) =>
      agent.capabilities.includes(cap)
    );

    if (matched.length > 0) {
      matches.push({
        agent,
        matched_capabilities: matched,
        match_score: matched.length / requiredCapabilities.length,
      });
    }
  }

  // Sort by match score descending, then by number of total capabilities (prefer specialists)
  matches.sort((a, b) => {
    if (b.match_score !== a.match_score) return b.match_score - a.match_score;
    return b.matched_capabilities.length - a.matched_capabilities.length;
  });

  return matches;
}

// ---------------------------------------------------------------------------
// Helper: resolve service binding for known agents
// ---------------------------------------------------------------------------
function getServiceBinding(env: Env, agentId: string): Fetcher | null {
  const bindings: Record<string, Fetcher | undefined> = {
    "echo-shared-brain": env.SHARED_BRAIN,
    "echo-engine-cloud": env.ENGINE_CLOUD,
    "echo-chat": env.ECHO_CHAT,
    "echo-engine-runtime": env.ENGINE_RUNTIME,
  };
  return bindings[agentId] ?? null;
}

// ---------------------------------------------------------------------------
// Helper: forward task to agent (prefer service binding, fallback to HTTP)
// ---------------------------------------------------------------------------
async function forwardTaskToAgent(
  env: Env,
  agent: Agent,
  taskId: string,
  taskBody: string,
  context: Record<string, unknown> | null,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const payload = JSON.stringify({
    a2a_task_id: taskId,
    task: taskBody,
    context: context ?? {},
    source: "echo-a2a-protocol",
    timestamp: new Date().toISOString(),
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-A2A-Task-ID": taskId,
    "X-A2A-Source": "echo-a2a-protocol",
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const binding = getServiceBinding(env, agent.agent_id);

    let response: Response;
    if (binding) {
      // Use service binding (zero-latency intra-Cloudflare)
      response = await binding.fetch("https://internal/a2a/task", {
        method: "POST",
        headers,
        body: payload,
        signal: controller.signal,
      });
    } else {
      // Fallback to HTTP
      response = await fetch(`${agent.endpoint}/a2a/task`, {
        method: "POST",
        headers,
        body: payload,
        signal: controller.signal,
      });
    }

    clearTimeout(timer);

    const contentType = response.headers.get("content-type") ?? "";
    let body: unknown;
    if (contentType.includes("application/json")) {
      body = await response.json();
    } else {
      body = await response.text();
    }

    return { ok: response.ok, status: response.status, body };
  } catch (err: unknown) {
    clearTimeout(timer);
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      body: { error: message, timeout: message.includes("abort") },
    };
  }
}

// ---------------------------------------------------------------------------
// Helper: get task from D1
// ---------------------------------------------------------------------------
async function getTaskFromD1(db: D1Database, taskId: string): Promise<Task | null> {
  const row = await db
    .prepare("SELECT * FROM tasks WHERE id = ?")
    .bind(taskId)
    .first<Record<string, unknown>>();

  if (!row) return null;

  return {
    id: row.id as string,
    task: row.task as string,
    required_capabilities: row.required_capabilities
      ? JSON.parse(row.required_capabilities as string)
      : [],
    priority: row.priority as Task["priority"],
    delegated_to: (row.delegated_to as string) || null,
    status: row.status as Task["status"],
    result: row.result ? JSON.parse(row.result as string) : null,
    created_at: row.created_at as string,
    completed_at: (row.completed_at as string) || null,
    execution_time_ms: (row.execution_time_ms as number) || null,
    context: row.context ? JSON.parse(row.context as string) : null,
  };
}

// ---------------------------------------------------------------------------
// Helper: get delegations for a task
// ---------------------------------------------------------------------------
async function getDelegationsForTask(
  db: D1Database,
  taskId: string
): Promise<Delegation[]> {
  const { results } = await db
    .prepare("SELECT * FROM delegations WHERE task_id = ? ORDER BY created_at ASC")
    .bind(taskId)
    .all<Record<string, unknown>>();

  return (results ?? []).map((row) => ({
    id: row.id as number,
    task_id: row.task_id as string,
    agent_id: row.agent_id as string,
    status: row.status as Delegation["status"],
    result: row.result ? JSON.parse(row.result as string) : null,
    created_at: row.created_at as string,
    completed_at: (row.completed_at as string) || null,
  }));
}

// ============================================================================
// ROUTES
// ============================================================================

// ---------------------------------------------------------------------------
// GET /.well-known/agent.json — A2A Agent Card (discovery endpoint)
// ---------------------------------------------------------------------------
app.get("/.well-known/agent.json", async (c) => {
  await ensureSeedAgents(c.env.AGENT_REGISTRY);
  const agents = await getAllAgents(c.env.AGENT_REGISTRY);

  const card: AgentCard = {
    name: "ECHO A2A Protocol",
    description:
      "Agent-to-Agent communication hub for the ECHO OMEGA PRIME fleet. " +
      "Provides standardized agent discovery, capability-based task delegation, " +
      "fan-out broadcast, and result aggregation across all ECHO workers and AI instances.",
    url: "https://echo-a2a-protocol.bmcii1976.workers.dev",
    version: VERSION,
    protocol: "echo-a2a/1.0",
    capabilities: [
      {
        id: "agent_discovery",
        name: "Agent Discovery",
        description: "Discover registered agents and their capabilities",
      },
      {
        id: "task_delegation",
        name: "Task Delegation",
        description: "Delegate tasks to the best-matching agent by capability",
      },
      {
        id: "task_broadcast",
        name: "Task Broadcast",
        description: "Fan-out tasks to all matching agents simultaneously",
      },
      {
        id: "result_aggregation",
        name: "Result Aggregation",
        description: "Collect and aggregate results from delegated tasks",
      },
      {
        id: "agent_health",
        name: "Agent Health Monitoring",
        description: "Track agent liveness via TTL-based registration",
      },
    ],
    skills: [
      {
        id: "delegate_task",
        name: "Delegate Task",
        description: "Send a task to the best-matching agent",
        input_schema: {
          type: "object",
          properties: {
            task: { type: "string" },
            required_capabilities: { type: "array", items: { type: "string" } },
            priority: { type: "string", enum: ["low", "normal", "high", "critical"] },
            timeout_ms: { type: "number" },
            context: { type: "object" },
          },
          required: ["task", "required_capabilities"],
        },
      },
      {
        id: "broadcast_task",
        name: "Broadcast Task",
        description: "Send a task to all matching agents",
        input_schema: {
          type: "object",
          properties: {
            task: { type: "string" },
            required_capabilities: { type: "array", items: { type: "string" } },
            priority: { type: "string", enum: ["low", "normal", "high", "critical"] },
          },
          required: ["task", "required_capabilities"],
        },
      },
      {
        id: "register_agent",
        name: "Register Agent",
        description: "Register an agent with capabilities for discovery",
        input_schema: {
          type: "object",
          properties: {
            agent_id: { type: "string" },
            name: { type: "string" },
            endpoint: { type: "string" },
            capabilities: { type: "array", items: { type: "string" } },
            skills: { type: "array", items: { type: "string" } },
            status: { type: "string", enum: ["online", "offline"] },
          },
          required: ["agent_id", "name", "endpoint", "capabilities"],
        },
      },
    ],
    agents: agents.map((a) => ({
      agent_id: a.agent_id,
      name: a.name,
      status: a.status,
      capabilities: a.capabilities,
      endpoint: a.endpoint,
    })),
  };

  return c.json(card);
});

// ---------------------------------------------------------------------------
// POST /agents/register — Register an agent
// ---------------------------------------------------------------------------
app.post("/agents/register", async (c) => {
  const body = await c.req.json<AgentRegistrationRequest>();

  if (!body.agent_id || !body.name || !body.endpoint || !body.capabilities?.length) {
    return c.json(
      {
        error: "Missing required fields: agent_id, name, endpoint, capabilities[]",
      },
      400
    );
  }

  const agent: Agent = {
    agent_id: body.agent_id,
    name: body.name,
    endpoint: body.endpoint,
    capabilities: body.capabilities,
    skills: body.skills ?? [],
    status: body.status ?? "online",
    metadata: body.metadata ?? {},
    registered_at: new Date().toISOString(),
    last_heartbeat: new Date().toISOString(),
  };

  const key = `${AGENT_KV_PREFIX}${agent.agent_id}`;
  await c.env.AGENT_REGISTRY.put(key, JSON.stringify(agent), {
    expirationTtl: AGENT_TTL,
  });

  // Update index
  const indexRaw = await c.env.AGENT_REGISTRY.get(AGENT_INDEX_KEY);
  const agentIds: string[] = indexRaw ? JSON.parse(indexRaw) : [];
  if (!agentIds.includes(agent.agent_id)) {
    agentIds.push(agent.agent_id);
    await c.env.AGENT_REGISTRY.put(AGENT_INDEX_KEY, JSON.stringify(agentIds));
  }

  return c.json({
    registered: true,
    agent_id: agent.agent_id,
    ttl_seconds: AGENT_TTL,
    message: `Agent '${agent.name}' registered. Must re-register within ${AGENT_TTL}s to stay active.`,
  });
});

// ---------------------------------------------------------------------------
// GET /agents — List all registered agents
// ---------------------------------------------------------------------------
app.get("/agents", async (c) => {
  await ensureSeedAgents(c.env.AGENT_REGISTRY);
  const agents = await getAllAgents(c.env.AGENT_REGISTRY);

  const capFilter = c.req.query("capability");
  const statusFilter = c.req.query("status");

  let filtered = agents;
  if (capFilter) {
    filtered = filtered.filter((a) => a.capabilities.includes(capFilter));
  }
  if (statusFilter) {
    filtered = filtered.filter((a) => a.status === statusFilter);
  }

  return c.json({
    agents: filtered,
    total: filtered.length,
    filters: { capability: capFilter ?? null, status: statusFilter ?? null },
  });
});

// ---------------------------------------------------------------------------
// GET /agents/:id — Get specific agent
// ---------------------------------------------------------------------------
app.get("/agents/:id", async (c) => {
  await ensureSeedAgents(c.env.AGENT_REGISTRY);
  const agentId = c.req.param("id");
  const agent = await getAgent(c.env.AGENT_REGISTRY, agentId);

  if (!agent) {
    return c.json({ error: `Agent '${agentId}' not found` }, 404);
  }

  return c.json(agent);
});

// ---------------------------------------------------------------------------
// POST /tasks/delegate — Delegate a task to the best-matching agent
// ---------------------------------------------------------------------------
app.post("/tasks/delegate", async (c) => {
  await ensureSeedAgents(c.env.AGENT_REGISTRY);

  const body = await c.req.json<TaskDelegationRequest>();

  if (!body.task || !body.required_capabilities?.length) {
    return c.json(
      { error: "Missing required fields: task, required_capabilities[]" },
      400
    );
  }

  const priority = body.priority ?? "normal";
  const timeoutMs = body.timeout_ms ?? 30000;

  // Find best matching agent
  const matches = await matchAgents(c.env.AGENT_REGISTRY, body.required_capabilities);

  if (matches.length === 0) {
    return c.json(
      {
        error: "No agents match the required capabilities",
        required: body.required_capabilities,
        suggestion: "Register an agent with these capabilities or broaden the requirement",
      },
      404
    );
  }

  const bestMatch = matches[0];
  const taskId = crypto.randomUUID();

  // Store task in D1
  await c.env.DB.prepare(
    `INSERT INTO tasks (id, task, required_capabilities, priority, delegated_to, status, context)
     VALUES (?, ?, ?, ?, ?, 'delegated', ?)`
  )
    .bind(
      taskId,
      body.task,
      JSON.stringify(body.required_capabilities),
      priority,
      bestMatch.agent.agent_id,
      body.context ? JSON.stringify(body.context) : null
    )
    .run();

  // Store delegation record
  await c.env.DB.prepare(
    `INSERT INTO delegations (task_id, agent_id, status) VALUES (?, ?, 'pending')`
  )
    .bind(taskId, bestMatch.agent.agent_id)
    .run();

  // Forward task to agent
  const startTime = Date.now();
  const result = await forwardTaskToAgent(
    c.env,
    bestMatch.agent,
    taskId,
    body.task,
    body.context ?? null,
    timeoutMs
  );
  const executionMs = Date.now() - startTime;

  // Update task with result
  if (result.ok) {
    await c.env.DB.prepare(
      `UPDATE tasks SET status = 'completed', result = ?, completed_at = datetime('now'), execution_time_ms = ?
       WHERE id = ?`
    )
      .bind(JSON.stringify(result.body), executionMs, taskId)
      .run();

    await c.env.DB.prepare(
      `UPDATE delegations SET status = 'completed', result = ?, completed_at = datetime('now')
       WHERE task_id = ? AND agent_id = ?`
    )
      .bind(JSON.stringify(result.body), taskId, bestMatch.agent.agent_id)
      .run();
  } else {
    await c.env.DB.prepare(
      `UPDATE tasks SET status = 'failed', result = ?, completed_at = datetime('now'), execution_time_ms = ?
       WHERE id = ?`
    )
      .bind(JSON.stringify(result.body), executionMs, taskId)
      .run();

    await c.env.DB.prepare(
      `UPDATE delegations SET status = 'failed', result = ?, completed_at = datetime('now')
       WHERE task_id = ? AND agent_id = ?`
    )
      .bind(JSON.stringify(result.body), taskId, bestMatch.agent.agent_id)
      .run();
  }

  return c.json({
    task_id: taskId,
    delegated_to: {
      agent_id: bestMatch.agent.agent_id,
      name: bestMatch.agent.name,
      endpoint: bestMatch.agent.endpoint,
      match_score: bestMatch.match_score,
      matched_capabilities: bestMatch.matched_capabilities,
    },
    status: result.ok ? "completed" : "failed",
    execution_time_ms: executionMs,
    result: result.body,
    all_candidates: matches.map((m) => ({
      agent_id: m.agent.agent_id,
      match_score: m.match_score,
      matched: m.matched_capabilities,
    })),
  });
});

// ---------------------------------------------------------------------------
// POST /tasks/broadcast — Fan-out task to ALL matching agents
// ---------------------------------------------------------------------------
app.post("/tasks/broadcast", async (c) => {
  await ensureSeedAgents(c.env.AGENT_REGISTRY);

  const body = await c.req.json<TaskBroadcastRequest>();

  if (!body.task || !body.required_capabilities?.length) {
    return c.json(
      { error: "Missing required fields: task, required_capabilities[]" },
      400
    );
  }

  const priority = body.priority ?? "normal";
  const timeoutMs = body.timeout_ms ?? 30000;

  const matches = await matchAgents(c.env.AGENT_REGISTRY, body.required_capabilities);

  if (matches.length === 0) {
    return c.json(
      {
        error: "No agents match the required capabilities",
        required: body.required_capabilities,
      },
      404
    );
  }

  const taskId = crypto.randomUUID();

  // Store broadcast task in D1
  await c.env.DB.prepare(
    `INSERT INTO tasks (id, task, required_capabilities, priority, status, context)
     VALUES (?, ?, ?, ?, 'broadcast', ?)`
  )
    .bind(
      taskId,
      body.task,
      JSON.stringify(body.required_capabilities),
      priority,
      body.context ? JSON.stringify(body.context) : null
    )
    .run();

  // Fan-out to all matching agents in parallel
  const delegationPromises = matches.map(async (match) => {
    // Record delegation
    await c.env.DB.prepare(
      `INSERT INTO delegations (task_id, agent_id, status) VALUES (?, ?, 'pending')`
    )
      .bind(taskId, match.agent.agent_id)
      .run();

    const startTime = Date.now();
    const result = await forwardTaskToAgent(
      c.env,
      match.agent,
      taskId,
      body.task,
      body.context ?? null,
      timeoutMs
    );
    const executionMs = Date.now() - startTime;

    const status = result.ok ? "completed" : "failed";

    // Update delegation record
    await c.env.DB.prepare(
      `UPDATE delegations SET status = ?, result = ?, completed_at = datetime('now')
       WHERE task_id = ? AND agent_id = ?`
    )
      .bind(status, JSON.stringify(result.body), taskId, match.agent.agent_id)
      .run();

    return {
      agent_id: match.agent.agent_id,
      name: match.agent.name,
      match_score: match.match_score,
      matched_capabilities: match.matched_capabilities,
      status,
      execution_time_ms: executionMs,
      result: result.body,
    };
  });

  const results = await Promise.allSettled(delegationPromises);

  const agentResults = results.map((r) => {
    if (r.status === "fulfilled") return r.value;
    return {
      agent_id: "unknown",
      name: "unknown",
      match_score: 0,
      matched_capabilities: [] as string[],
      status: "failed" as const,
      execution_time_ms: 0,
      result: { error: r.reason?.message ?? "Promise rejected" },
    };
  });

  const completedCount = agentResults.filter((r) => r.status === "completed").length;
  const failedCount = agentResults.filter((r) => r.status === "failed").length;

  // Update parent task
  const overallStatus =
    completedCount === agentResults.length
      ? "completed"
      : completedCount > 0
        ? "partial"
        : "failed";

  await c.env.DB.prepare(
    `UPDATE tasks SET status = ?, result = ?, completed_at = datetime('now'),
     delegated_to = ? WHERE id = ?`
  )
    .bind(
      overallStatus,
      JSON.stringify(agentResults),
      agentResults.map((r) => r.agent_id).join(","),
      taskId
    )
    .run();

  return c.json({
    task_id: taskId,
    broadcast_to: agentResults.length,
    completed: completedCount,
    failed: failedCount,
    status: overallStatus,
    results: agentResults,
  });
});

// ---------------------------------------------------------------------------
// GET /tasks/:id — Get task status and result
// ---------------------------------------------------------------------------
app.get("/tasks/:id", async (c) => {
  const taskId = c.req.param("id");
  const task = await getTaskFromD1(c.env.DB, taskId);

  if (!task) {
    return c.json({ error: `Task '${taskId}' not found` }, 404);
  }

  const delegations = await getDelegationsForTask(c.env.DB, taskId);

  return c.json({
    task,
    delegations,
  });
});

// ---------------------------------------------------------------------------
// POST /tasks/:id/result — Agent reports task completion
// ---------------------------------------------------------------------------
app.post("/tasks/:id/result", async (c) => {
  const taskId = c.req.param("id");
  const body = await c.req.json<TaskResultSubmission>();

  if (!body.agent_id || body.result === undefined || !body.status) {
    return c.json(
      { error: "Missing required fields: agent_id, result, status" },
      400
    );
  }

  // Verify task exists
  const task = await getTaskFromD1(c.env.DB, taskId);
  if (!task) {
    return c.json({ error: `Task '${taskId}' not found` }, 404);
  }

  // Update delegation record
  await c.env.DB.prepare(
    `UPDATE delegations SET status = ?, result = ?, completed_at = datetime('now')
     WHERE task_id = ? AND agent_id = ?`
  )
    .bind(body.status, JSON.stringify(body.result), taskId, body.agent_id)
    .run();

  // For single-delegation tasks, update the task itself
  if (task.status !== "broadcast") {
    await c.env.DB.prepare(
      `UPDATE tasks SET status = ?, result = ?, completed_at = datetime('now'), execution_time_ms = ?
       WHERE id = ?`
    )
      .bind(body.status, JSON.stringify(body.result), body.execution_time_ms, taskId)
      .run();
  } else {
    // For broadcast tasks, check if all delegations are done
    const delegations = await getDelegationsForTask(c.env.DB, taskId);
    const allDone = delegations.every(
      (d) => d.status === "completed" || d.status === "failed" || d.status === "partial"
    );

    if (allDone) {
      const completedCount = delegations.filter((d) => d.status === "completed").length;
      const overallStatus =
        completedCount === delegations.length
          ? "completed"
          : completedCount > 0
            ? "partial"
            : "failed";

      const aggregatedResults = delegations.map((d) => ({
        agent_id: d.agent_id,
        status: d.status,
        result: d.result,
      }));

      await c.env.DB.prepare(
        `UPDATE tasks SET status = ?, result = ?, completed_at = datetime('now')
         WHERE id = ?`
      )
        .bind(overallStatus, JSON.stringify(aggregatedResults), taskId)
        .run();
    }
  }

  return c.json({
    accepted: true,
    task_id: taskId,
    agent_id: body.agent_id,
    status: body.status,
  });
});

// ---------------------------------------------------------------------------
// GET /tasks — List recent tasks
// ---------------------------------------------------------------------------
app.get("/tasks", async (c) => {
  const status = c.req.query("status");
  const limit = parseInt(c.req.query("limit") ?? "50", 10);
  const offset = parseInt(c.req.query("offset") ?? "0", 10);

  let query = "SELECT * FROM tasks";
  const params: unknown[] = [];

  if (status) {
    query += " WHERE status = ?";
    params.push(status);
  }

  query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
  params.push(limit, offset);

  const stmt = c.env.DB.prepare(query);
  const bound = params.length === 3
    ? stmt.bind(params[0], params[1], params[2])
    : stmt.bind(params[0], params[1]);

  const { results } = await bound.all<Record<string, unknown>>();

  const tasks: Task[] = (results ?? []).map((row) => ({
    id: row.id as string,
    task: row.task as string,
    required_capabilities: row.required_capabilities
      ? JSON.parse(row.required_capabilities as string)
      : [],
    priority: row.priority as Task["priority"],
    delegated_to: (row.delegated_to as string) || null,
    status: row.status as Task["status"],
    result: row.result ? JSON.parse(row.result as string) : null,
    created_at: row.created_at as string,
    completed_at: (row.completed_at as string) || null,
    execution_time_ms: (row.execution_time_ms as number) || null,
    context: row.context ? JSON.parse(row.context as string) : null,
  }));

  // Get total count
  const countQuery = status
    ? "SELECT COUNT(*) as count FROM tasks WHERE status = ?"
    : "SELECT COUNT(*) as count FROM tasks";
  const countStmt = status
    ? c.env.DB.prepare(countQuery).bind(status)
    : c.env.DB.prepare(countQuery);
  const countResult = await countStmt.first<{ count: number }>();

  return c.json({
    tasks,
    total: countResult?.count ?? 0,
    limit,
    offset,
  });
});

// ---------------------------------------------------------------------------
// GET /health — Health check
// ---------------------------------------------------------------------------
app.get("/health", async (c) => {
  await ensureSeedAgents(c.env.AGENT_REGISTRY);

  const agents = await getAllAgents(c.env.AGENT_REGISTRY);
  const onlineCount = agents.filter((a) => a.status === "online").length;
  const offlineCount = agents.filter((a) => a.status === "offline").length;

  // Task stats from D1
  let taskStats = { total: 0, pending: 0, completed: 0, failed: 0 };
  try {
    const statsRows = await c.env.DB.prepare(
      `SELECT status, COUNT(*) as count FROM tasks GROUP BY status`
    ).all<{ status: string; count: number }>();

    for (const row of statsRows.results ?? []) {
      taskStats.total += row.count;
      if (row.status === "pending" || row.status === "delegated") taskStats.pending += row.count;
      else if (row.status === "completed") taskStats.completed += row.count;
      else if (row.status === "failed") taskStats.failed += row.count;
    }
  } catch {
    // D1 might not be initialized yet
  }

  const health: HealthResponse = {
    status: onlineCount > 0 ? "healthy" : "degraded",
    uptime_check: "ok",
    agents: {
      total: agents.length,
      online: onlineCount,
      offline: offlineCount,
    },
    tasks: taskStats,
    version: VERSION,
    timestamp: new Date().toISOString(),
  };

  return c.json(health);
});

// ---------------------------------------------------------------------------
// GET /protocol — Full A2A protocol documentation
// ---------------------------------------------------------------------------
app.get("/protocol", async (c) => {
  return c.json({
    protocol: "echo-a2a/1.0",
    version: VERSION,
    description:
      "ECHO Agent-to-Agent Protocol enables standardized communication between " +
      "autonomous AI agents in the ECHO OMEGA PRIME fleet. Agents register their " +
      "capabilities, and tasks are routed to the best-matching agent based on " +
      "capability intersection scoring.",
    concepts: {
      agent:
        "An autonomous worker (Cloudflare Worker, Claude Code instance, or local service) " +
        "that registers capabilities and can receive tasks.",
      capability:
        "A named ability an agent possesses (e.g., 'engine_query', 'memory_store', 'conversation').",
      task:
        "A unit of work delegated to an agent. Contains a description, required capabilities, " +
        "priority, optional context, and a timeout.",
      delegation:
        "A record of a task being assigned to a specific agent, with status tracking.",
      broadcast:
        "A fan-out task sent to ALL matching agents simultaneously, with aggregated results.",
      agent_card:
        "A discovery document at /.well-known/agent.json describing the protocol hub " +
        "and all registered agents.",
    },
    endpoints: {
      discovery: {
        "GET /.well-known/agent.json": "Agent card — discovery endpoint per A2A spec",
        "GET /agents": "List all registered agents (filterable by ?capability= and ?status=)",
        "GET /agents/:id": "Get specific agent details",
        "POST /agents/register": "Register or re-register an agent (TTL: 1 hour)",
      },
      tasks: {
        "POST /tasks/delegate": "Delegate task to best-matching agent",
        "POST /tasks/broadcast": "Fan-out task to all matching agents",
        "GET /tasks": "List recent tasks (filterable by ?status=, ?limit=, ?offset=)",
        "GET /tasks/:id": "Get task status, result, and delegation records",
        "POST /tasks/:id/result": "Agent reports task completion",
      },
      system: {
        "GET /health": "Health check with agent and task statistics",
        "GET /protocol": "This protocol documentation",
      },
    },
    capability_matching: {
      algorithm:
        "Tasks specify required_capabilities[]. Each online agent's capabilities[] " +
        "is intersected with the requirement. Match score = intersection size / required size. " +
        "Agents are ranked by match score descending. For delegation, the top-ranked agent " +
        "receives the task. For broadcast, all agents with score > 0 receive it.",
      example: {
        required: ["engine_query", "report_generation"],
        agent_capabilities: ["engine_query", "domain_analysis", "report_generation", "case_model"],
        match_score: 1.0,
        matched: ["engine_query", "report_generation"],
      },
    },
    agent_lifecycle: {
      registration:
        "POST /agents/register with agent_id, name, endpoint, capabilities[]. " +
        "Stored in KV with 1-hour TTL. Agents must re-register hourly to stay discoverable.",
      discovery:
        "Other agents (or orchestrators) call GET /agents or /.well-known/agent.json " +
        "to discover available agents and their capabilities.",
      task_reception:
        "When delegated a task, the agent receives a POST to its /a2a/task endpoint " +
        "with {a2a_task_id, task, context, source, timestamp}.",
      result_reporting:
        "After processing, the agent calls POST /tasks/:id/result with " +
        "{agent_id, result, status, execution_time_ms}.",
    },
    priority_levels: {
      low: "Background task, no urgency (timeout: 60s default)",
      normal: "Standard task (timeout: 30s default)",
      high: "Urgent task, process ahead of normal queue (timeout: 15s default)",
      critical: "Emergency — process immediately, alert if failed (timeout: 10s default)",
    },
    service_bindings: {
      description:
        "When the target agent is a Cloudflare Worker with a service binding configured, " +
        "the task is forwarded via zero-latency intra-Cloudflare routing instead of HTTP. " +
        "This eliminates network round-trips for co-located workers.",
      bound_agents: [
        "echo-shared-brain",
        "echo-engine-cloud",
        "echo-chat",
        "echo-engine-runtime",
      ],
    },
    pre_seeded_agents: SEED_AGENTS.map((a) => ({
      agent_id: a.agent_id,
      name: a.name,
      capabilities: a.capabilities,
      endpoint: a.endpoint,
    })),
  });
});

// ---------------------------------------------------------------------------
// GET / — Root redirect to protocol docs
// ---------------------------------------------------------------------------
app.get("/", async (c) => {
  return c.json({
    name: "ECHO A2A Protocol",
    version: VERSION,
    status: "operational",
    endpoints: {
      agent_card: "/.well-known/agent.json",
      agents: "/agents",
      delegate: "/tasks/delegate",
      broadcast: "/tasks/broadcast",
      tasks: "/tasks",
      health: "/health",
      protocol: "/protocol",
    },
    documentation: "GET /protocol for full A2A protocol specification",
  });
});

// ---------------------------------------------------------------------------
// 404 fallback
// ---------------------------------------------------------------------------
app.notFound((c) => {
  return c.json(
    {
      error: "Not found",
      path: c.req.path,
      method: c.req.method,
      hint: "GET /protocol for available endpoints",
    },
    404
  );
});

// ---------------------------------------------------------------------------
// Global error handler
// ---------------------------------------------------------------------------
app.onError((err, c) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;

  return c.json(
    {
      error: message,
      path: c.req.path,
      method: c.req.method,
      timestamp: new Date().toISOString(),
      ...(c.env.ENVIRONMENT !== "production" ? { stack } : {}),
    },
    500
  );
});

export default app;
