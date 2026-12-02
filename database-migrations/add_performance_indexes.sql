-- Index de performance (2026-12-02)
-- Constat : AUCUNE colonne de liaison n'avait d'index. Chaque chargement
-- relisait des tables entières pour chaque ligne (compteurs : product_variants
-- lue en entier 50 millions de fois, order_items 5 millions, payments 2,8 millions).
--
-- Sans risque pour les données : un index ne modifie AUCUNE ligne ; il peut
-- être supprimé à tout moment (DROP INDEX). CONCURRENTLY = pas de blocage des
-- tables pendant la création (l'application reste utilisable).
-- À exécuter HORS transaction (pas de BEGIN/COMMIT), avec psql.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_order_items_order_id        ON public.order_items (order_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_order_items_product_id      ON public.order_items (product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_invoice_id         ON public.payments (invoice_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_order_id           ON public.payments (order_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_client_id          ON public.payments (client_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_cash_session_id    ON public.payments (cash_session_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_order_id           ON public.invoices (order_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_client_id          ON public.invoices (client_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_cash_session_id    ON public.invoices (cash_session_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_created_at         ON public.invoices (created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_client_id            ON public.orders (client_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_created_by           ON public.orders (created_by);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_employee_id          ON public.orders (employee_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_order_date           ON public.orders (order_date DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_product_variants_product_id ON public.product_variants (product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_product_variants_primary_id ON public.product_variants (primary_variant_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_products_category_id        ON public.products (category_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stock_product_id            ON public.stock (product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_warehouse_stock_product_id  ON public.warehouse_stock (product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_clients_created_by          ON public.clients (created_by);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_clients_commercial_id       ON public.clients (commercial_id);

-- Statistiques à jour pour que la base choisisse ces index
ANALYZE public.order_items, public.payments, public.invoices, public.orders,
        public.product_variants, public.products, public.stock, public.warehouse_stock, public.clients;
