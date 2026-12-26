package main

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pglogrepl"
)

type transaction struct {
	Part      int `json:",omitempty"`
	Position  string
	Committed time.Time
	Events    []ChangeEvent
}

type decoder struct {
	relations map[uint32]*pglogrepl.RelationMessage
	xid       uint32
	events    []ChangeEvent
	active    bool
}

// PostgreSQL sends text values in column order. Preserve integer precision and
// distinguish SQL NULL from a missing, unchanged TOAST value.
func value(oid uint32, raw []byte) any {
	text := string(raw)
	switch oid {
	case 20, 21, 23, 26:
		return json.Number(text)
	case 16:
		return text == "t"
	default:
		return text
	}
}

func tuple(rel *pglogrepl.RelationMessage, data *pglogrepl.TupleData) (map[string]any, error) {
	if data == nil || len(data.Columns) != len(rel.Columns) {
		return nil, fmt.Errorf("unexpected tuple for %s", rel.RelationName)
	}
	row := make(map[string]any)
	for i, col := range data.Columns {
		field := rel.Columns[i]
		switch col.DataType {
		case 't':
			row[field.Name] = value(field.DataType, col.Data)
		case 'n':
			row[field.Name] = nil
		case 'u': // unchanged large column
		default:
			return nil, fmt.Errorf("unsupported tuple encoding %q", col.DataType)
		}
	}
	return row, nil
}

func (d *decoder) change(id uint32, operation string, before, after *pglogrepl.TupleData) error {
	rel := d.relations[id]
	if !d.active || rel == nil {
		return fmt.Errorf("unexpected change for relation %d", id)
	}
	event := ChangeEvent{Table: tableName(rel.Namespace, rel.RelationName), Operation: operation, TransactionID: d.xid}
	var err error
	if after != nil {
		event.After, err = tuple(rel, after)
		if err != nil {
			return err
		}
	}
	keyRow := event.After
	if before != nil {
		keyRow, err = tuple(rel, before)
		if err != nil {
			return err
		}
	}
	event.PrimaryKey = map[string]any{}
	for _, col := range rel.Columns {
		if col.Flags&1 == 0 || (rel.ReplicaIdentity == 'f' && col.Name != "id") {
			continue
		}
		key := keyRow[col.Name]
		if key == nil {
			return fmt.Errorf("missing key %s.%s", rel.RelationName, col.Name)
		}
		event.PrimaryKey[col.Name] = key
	}
	if len(event.PrimaryKey) == 0 {
		return fmt.Errorf("no replica identity for %s", rel.RelationName)
	}
	d.events = append(d.events, event)
	return nil
}

func (d *decoder) accept(message pglogrepl.Message) (*transaction, error) {
	switch m := message.(type) {
	case *pglogrepl.RelationMessage:
		if d.relations == nil {
			d.relations = make(map[uint32]*pglogrepl.RelationMessage)
		}
		d.relations[m.RelationID] = m
	case *pglogrepl.BeginMessage:
		if d.active {
			return nil, fmt.Errorf("nested transaction")
		}
		d.active = true
		d.xid = m.Xid
	case *pglogrepl.InsertMessage:
		return nil, d.change(m.RelationID, "INSERT", nil, m.Tuple)
	case *pglogrepl.UpdateMessage:
		return nil, d.change(m.RelationID, "UPDATE", m.OldTuple, m.NewTuple)
	case *pglogrepl.DeleteMessage:
		return nil, d.change(m.RelationID, "DELETE", m.OldTuple, nil)
	case *pglogrepl.CommitMessage:
		if !d.active {
			return nil, fmt.Errorf("commit without begin")
		}
		batch := &transaction{Position: m.TransactionEndLSN.String(), Committed: m.CommitTime, Events: d.events}
		for i := range batch.Events {
			batch.Events[i].LSN = batch.Position
			batch.Events[i].EventID = fmt.Sprintf("%s:%d", batch.Position, i)
		}
		d.events = nil
		d.active = false
		return batch, nil
	case *pglogrepl.TypeMessage, *pglogrepl.OriginMessage:
	default:
		return nil, fmt.Errorf("unsupported replication message %T", message)
	}
	return nil, nil
}
