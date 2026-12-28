package main

import (
	"context"
	"errors"
	"time"
)

type worker struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// A worker owns its connection. Stopping delivery leaves the slot and the
// capture worker active, so the queue can absorb new committed transactions.
func (a *control) startWorker(side string) {
	if a.workers[side] != nil {
		return
	}
	ctx, cancel := context.WithCancel(a.runCtx)
	w := &worker{cancel: cancel, done: make(chan struct{})}
	a.workers[side] = w
	e := a.engine
	fn := e.capture
	if side == "destination" {
		fn = e.delivery
		e.mu.Lock()
		e.lastDelivery = time.Now()
		e.mu.Unlock()
	}
	go func() { defer close(w.done); e.retry(ctx, side, fn) }()
}

func (a *control) stopWorker(side string) {
	w := a.workers[side]
	if w == nil {
		return
	}
	w.cancel()
	<-w.done
	delete(a.workers, side)
}

func (a *control) setWorker(side string, run bool) error {
	if a.engine == nil {
		return errors.New("pipeline is not configured")
	}
	if side != "source" && side != "destination" {
		return errors.New("unknown worker")
	}
	if a.cancel == nil {
		return errors.New("resume the pipeline first")
	}
	if err := persistFlag(a.path+"."+side+".paused", !run); err != nil {
		return err
	}
	if run {
		a.startWorker(side)
	} else {
		a.stopWorker(side)
		a.engine.report(side, "paused")
	}
	return nil
}
