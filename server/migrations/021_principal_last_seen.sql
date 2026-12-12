-- ---------------------------------------------------------------------------------------------------------
-- When a service principal last authenticated (set by the server, at most once a minute), so the owner can see that a newly connected agent has
-- actually reached us, and which agents have gone quiet. It changes nothing about what a principal may do.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE service_principal ADD COLUMN last_seen_at TIMESTAMPTZ;
