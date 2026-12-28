package main

import (
	"os"
	"testing"
)

func TestJoinValidation(t *testing.T) {
	tables := []joinTable{
		{Source: "shop", Table: "orders", Columns: []column{{Name: "id"}, {Name: "quantity"}}},
		{Source: "warehouse", Table: "shipments", Columns: []column{{Name: "id"}, {Name: "order_id"}}},
	}
	spec := joinSpec{Left: "orders", Right: "shipments", LeftKey: "id", RightKey: "order_id", Mode: "left"}
	if _, err := spec.query(tables); err != nil {
		t.Fatal(err)
	}
	spec.RightKey = "order_id; SELECT 1"
	if _, err := spec.query(tables); err == nil {
		t.Fatal("unknown column accepted")
	}
	spec.RightKey = "order_id"
	tables[1].Source = tables[0].Source
	if _, err := spec.query(tables); err == nil {
		t.Fatal("same source accepted")
	}
}

func TestCombinedView(t *testing.T) {
	if os.Getenv("DATARELAY_INTEGRATION") != "1" {
		t.Skip("integration disabled")
	}
	_, _, dst := pipelineFixture(t)
	ctx := t.Context()
	if _, err := dst.Exec(ctx, `CREATE TABLE shipments (warehouse_id integer,shipment_id bigint,carrier text,shipped_at timestamptz,order_id bigint);
 INSERT INTO orders VALUES (1,101,2),(2,102,1)`); err != nil {
		t.Fatal(err)
	}
	sql, err := os.ReadFile("demo-views.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = dst.Exec(ctx, string(sql)); err != nil {
		t.Fatal(err)
	}
	check := func(want int, carrier string) {
		t.Helper()
		result, err := previewJoin(ctx, dst, "SELECT * FROM datarelay_views.order_shipments ORDER BY order_id, shipment_id")
		if err != nil || len(result.Rows) != want {
			t.Fatalf("rows: %v %v", result, err)
		}
		if result.Rows[want-1][5] != nil {
			t.Fatal("unshipped order lost")
		}
		if carrier != "" && (result.Rows[0][5] == nil || *result.Rows[0][5] != carrier) {
			t.Fatal("shipment missing")
		}
	}
	check(2, "")
	if _, err := dst.Exec(ctx, "INSERT INTO shipments VALUES (1,1,'Demo',NULL,1),(1,2,'Other',NULL,1)"); err != nil {
		t.Fatal(err)
	}
	check(3, "Demo")
	if _, err := dst.Exec(ctx, "UPDATE orders SET quantity=5 WHERE id=1; UPDATE shipments SET carrier='Updated' WHERE shipment_id=1"); err != nil {
		t.Fatal(err)
	}
	check(3, "Updated")
	result, err := previewJoin(ctx, dst, "SELECT quantity FROM datarelay_views.order_shipments WHERE order_id=1")
	if err != nil || *result.Rows[0][0] != "5" {
		t.Fatal("order change missing")
	}
	if _, err := dst.Exec(ctx, "DELETE FROM shipments WHERE order_id=1"); err != nil {
		t.Fatal(err)
	}
	check(2, "")
}
