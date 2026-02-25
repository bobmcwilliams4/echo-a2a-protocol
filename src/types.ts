// ============================================================================
// ECHO A2A Protocol — Type Definitions
// Agent-to-Agent communication protocol for the ECHO fleet system
// ============================================================================

export interface Agent {
  agent_id: string;
  name: string;
  endpoint: string;
  capabilities: string[];
  skills: string[];
  status: "online" | "offline";
  metadata: Record<string, unknown>;
  registered_at: string;
  last_heartbeat: string;
}

export interface AgentCard {
  name: string;
  description: string;
  url: string;
  version: string;
  capabilities: AgentCapability[];
  skills: AgentSkill[];
  agents: AgentSummary[];
  protocol: string;
}

export interface AgentCapability {
  id: string;
  name: string;
  description: string;
}

export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
}

export interface AgentSummary {
  agent_id: string;
  name: string;
  status: "online" | "offline";
  capabilities: string[];
  endpoint: string;
}

export interface TaskDelegationRequest {
  task: string;
  required_capabilities: string[];
  priority: "low" | "normal" | "high" | "critical";
  timeout_ms?: number;
  context?: Record<string, unknown>;
}

export interface TaskBroadcastRequest {
  task: string;
  required_capabilities: string[];
  priority: "low" | "normal" | "high" | "critical";
  timeout_ms?: number;
  context?: Record<string, unknown>;
}

export interface Task {
  id: string;
  task: string;
  required_capabilities: string[];
  priority: "low" | "normal" | "high" | "critical";
  delegated_to: string | null;
  status: "pending" | "delegated" | "running" | "completed" | "failed" | "partial" | "broadcast";
  result: unknown;
  created_at: string;
  completed_at: string | null;
  execution_time_ms: number | null;
  context: Record<string, unknown> | null;
}

export interface TaskResultSubmission {
  agent_id: string;
  result: unknown;
  status: "completed" | "failed" | "partial";
  execution_time_ms: number;
}

export interface Delegation {
  id: number;
  task_id: string;
  agent_id: string;
  status: "pending" | "running" | "completed" | "failed" | "partial";
  result: unknown;
  created_at: string;
  completed_at: string | null;
}

export interface AgentRegistrationRequest {
  agent_id: string;
  name: string;
  endpoint: string;
  capabilities: string[];
  skills: string[];
  status: "online" | "offline";
  metadata?: Record<string, unknown>;
}

export interface HealthResponse {
  status: "healthy" | "degraded" | "unhealthy";
  uptime_check: string;
  agents: {
    total: number;
    online: number;
    offline: number;
  };
  tasks: {
    total: number;
    pending: number;
    completed: number;
    failed: number;
  };
  version: string;
  timestamp: string;
}

export interface CapabilityMatch {
  agent: Agent;
  matched_capabilities: string[];
  match_score: number;
}

export interface Env {
  DB: D1Database;
  AGENT_REGISTRY: KVNamespace;
  SHARED_BRAIN: Fetcher;
  ENGINE_CLOUD: Fetcher;
  ECHO_CHAT: Fetcher;
  ENGINE_RUNTIME: Fetcher;
  ENVIRONMENT: string;
}
