-- What paid for a row's model calls: gateway (the API credit, through the AI
-- Gateway) or subscription (a Claude plan, through Claude Code on the Mac).
-- Only gateway rows count toward the month's cap and a wave's.
ALTER TABLE rows ADD COLUMN credentials TEXT NOT NULL DEFAULT 'gateway';
