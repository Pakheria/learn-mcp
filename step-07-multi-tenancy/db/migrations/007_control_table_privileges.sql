-- The runtime reads the control table to choose the right database, but it
-- must never change a company's tier. Only the owner role (migrations and the
-- set-tier script) may write it. A compromised or buggy tool could otherwise
-- move a company between databases; row-level security would keep the rows
-- apart, but the routing control plane stays read-only to the runtime.
REVOKE INSERT, UPDATE, DELETE ON public.tenants FROM app_connector;
