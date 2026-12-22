-- Whether a person may answer a proposal in the client that runs the AI.
ALTER TABLE mcp_policy
  ADD COLUMN assistant_approval INTEGER NOT NULL DEFAULT 1 CHECK (assistant_approval IN (0,1));
