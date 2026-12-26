package main

import (
	"github.com/jackc/pglogrepl"
	"testing"
)

func TestCommitGroupsChanges(t *testing.T) {
	var d decoder
	rel := &pglogrepl.RelationMessage{RelationID: 1, Namespace: "public", RelationName: "products", Columns: []*pglogrepl.RelationMessageColumn{{Flags: 1, Name: "id", DataType: 20}, {Name: "name", DataType: 25}}}
	row := &pglogrepl.TupleData{Columns: []*pglogrepl.TupleDataColumn{{DataType: 't', Data: []byte("9007199254740993")}, {DataType: 'n'}}}
	for _, m := range []pglogrepl.Message{rel, &pglogrepl.BeginMessage{Xid: 7}, &pglogrepl.InsertMessage{RelationID: 1, Tuple: row}, &pglogrepl.DeleteMessage{RelationID: 1, OldTuple: row}} {
		if batch, err := d.accept(m); err != nil || batch != nil {
			t.Fatalf("premature transaction: %v %v", batch, err)
		}
	}
	batch, err := d.accept(&pglogrepl.CommitMessage{TransactionEndLSN: 32})
	if err != nil || len(batch.Events) != 2 || batch.Events[0].EventID != "0/20:0" || batch.Events[1].After != nil {
		t.Fatalf("unexpected commit: %v %v", batch, err)
	}
}
