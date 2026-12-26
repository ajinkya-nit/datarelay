package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pglogrepl"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgproto3"
)

const slot = "datarelay_v1"
const publication = "datarelay_v1"

func stream(ctx context.Context, conn *pgconn.PgConn, start string, save func(context.Context, transaction) error) error {
	position, err := pglogrepl.ParseLSN(start)
	if err != nil {
		return err
	}
	options := pglogrepl.StartReplicationOptions{PluginArgs: []string{"proto_version '1'", "publication_names '" + publication + "'"}}
	if err := pglogrepl.StartReplication(ctx, conn, slot, position, options); err != nil {
		return err
	}
	var decode decoder
	next := time.Now()
	for ctx.Err() == nil {
		if !time.Now().Before(next) {
			err := pglogrepl.SendStandbyStatusUpdate(ctx, conn, pglogrepl.StandbyStatusUpdate{WALWritePosition: position})
			if err != nil {
				return err
			}
			next = time.Now().Add(5 * time.Second)
		}
		readCtx, cancel := context.WithDeadline(ctx, next)
		msg, err := conn.ReceiveMessage(readCtx)
		cancel()
		if pgconn.Timeout(err) && ctx.Err() == nil {
			continue
		}
		if err != nil {
			return err
		}
		switch m := msg.(type) {
		case *pgproto3.ErrorResponse:
			return pgconn.ErrorResponseToPgError(m)
		case *pgproto3.CopyData:
			if len(m.Data) == 0 {
				return errors.New("empty replication message")
			}
			switch m.Data[0] {
			case pglogrepl.PrimaryKeepaliveMessageByteID:
				keep, err := pglogrepl.ParsePrimaryKeepaliveMessage(m.Data[1:])
				if err != nil {
					return err
				}
				if keep.ReplyRequested {
					next = time.Now()
				}
			case pglogrepl.XLogDataByteID:
				data, err := pglogrepl.ParseXLogData(m.Data[1:])
				if err != nil {
					return err
				}
				message, err := pglogrepl.Parse(data.WALData)
				if err != nil {
					return err
				}
				batch, err := decode.accept(message)
				if err != nil {
					return err
				}
				if batch == nil {
					continue
				}
				end, err := pglogrepl.ParseLSN(batch.Position)
				if err != nil {
					return err
				}
				if end <= position {
					continue
				}
				// Only advance the flush position after the whole transaction is durable.
				if err := save(ctx, *batch); err != nil {
					return fmt.Errorf("store %s: %w", batch.Position, err)
				}
				position = end
				next = time.Now()
			default:
				return fmt.Errorf("unexpected replication data %q", m.Data[0])
			}
		}
	}
	return ctx.Err()
}
