CREATE SCHEMA IF NOT EXISTS datarelay_views;
CREATE OR REPLACE VIEW datarelay_views.order_shipments AS
SELECT o.id AS order_id, o.product_id, o.quantity,
       s.warehouse_id, s.shipment_id, s.carrier, s.shipped_at
FROM public.orders AS o
LEFT JOIN public.shipments AS s ON s.order_id = o.id;
