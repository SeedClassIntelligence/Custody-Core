-- ---------------------------------------------------------------------------------------------------------
-- Strict protocol, step 2 (docs/STRICT_PROTOCOL.md): the project's CI principal.
-- With the strict protocol on and a CI principal registered, every automated session of the project is asked for signed "forge.gate" evidence
-- from that principal, and promotion stays blocked until it is there. No principal registered: nothing is required (shown as "not provable").
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE project ADD COLUMN gate_principal_id UUID REFERENCES service_principal(id);
