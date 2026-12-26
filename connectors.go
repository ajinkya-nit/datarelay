package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

func rowID(key map[string]any) string {
	data, _ := json.Marshal(key)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func previousID(event ChangeEvent) string {
	if event.Operation != "UPDATE" {
		return ""
	}
	updated := map[string]any{}
	for name, old := range event.PrimaryKey {
		if v, ok := event.After[name]; ok {
			updated[name] = v
		} else {
			updated[name] = old
		}
	}
	if rowID(updated) == rowID(event.PrimaryKey) {
		return ""
	}
	return rowID(updated)
}

type redisSink struct{ client *redis.Client }

func openRedis(ctx context.Context, dsn string) (sinkConnector, error) {
	options, err := redis.ParseURL(dsn)
	if err != nil {
		return nil, errors.New("invalid Redis URL")
	}
	client := redis.NewClient(options)
	if err = client.Ping(ctx).Err(); err != nil {
		client.Close()
		return nil, err
	}
	return redisSink{client}, nil
}
func (s redisSink) ping(ctx context.Context) error { return s.client.Ping(ctx).Err() }
func (s redisSink) close()                         { s.client.Close() }
func (s redisSink) apply(ctx context.Context, pipeline string, batch transaction) error {
	_, err := s.client.TxPipelined(ctx, func(pipe redis.Pipeliner) error {
		for _, event := range batch.Events {
			prefix := "datarelay:" + pipeline + ":" + event.Table + ":"
			key := prefix + rowID(event.PrimaryKey)
			if event.Operation == "DELETE" {
				pipe.Del(ctx, key)
				continue
			}
			if next := previousID(event); next != "" {
				pipe.Del(ctx, key)
				key = prefix + next
			}
			if event.Operation == "INSERT" {
				pipe.Del(ctx, key)
			}
			for field, value := range event.After {
				data, err := json.Marshal(value)
				if err != nil {
					return err
				}
				pipe.HSet(ctx, key, field, data)
			}
		}
		return nil
	})
	return err
}

type searchSink struct {
	base   string
	auth   *url.Userinfo
	client *http.Client
}

func openSearch(ctx context.Context, dsn string) (sinkConnector, error) {
	u, err := url.Parse(dsn)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("invalid Elasticsearch URL")
	}
	auth := u.User
	u.User = nil
	s := searchSink{base: strings.TrimRight(u.String(), "/"), auth: auth, client: &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if err = s.ping(ctx); err != nil {
		return nil, err
	}
	return s, nil
}
func (s searchSink) close() { s.client.CloseIdleConnections() }
func (s searchSink) request(ctx context.Context, method, path string, data []byte) error {
	req, err := http.NewRequestWithContext(ctx, method, s.base+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	if s.auth != nil {
		password, _ := s.auth.Password()
		req.SetBasicAuth(s.auth.Username(), password)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if method == "DELETE" && resp.StatusCode == 404 {
		return nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("Elasticsearch %s: HTTP %d", method, resp.StatusCode)
	}
	_, err = io.Copy(io.Discard, resp.Body)
	return err
}
func (s searchSink) ping(ctx context.Context) error { return s.request(ctx, "GET", "/", nil) }
func (s searchSink) apply(ctx context.Context, pipeline string, batch transaction) error {
	for _, event := range batch.Events {
		index := fmt.Sprintf("datarelay-%x", sha256.Sum256([]byte(pipeline+":"+event.Table)))
		path := "/" + index + "/"
		id := rowID(event.PrimaryKey)
		if event.Operation == "DELETE" {
			if err := s.request(ctx, "DELETE", path+"_doc/"+id, nil); err != nil {
				return err
			}
			continue
		}
		if next := previousID(event); next != "" {
			if err := s.request(ctx, "DELETE", path+"_doc/"+id, nil); err != nil {
				return err
			}
			id = next
		}
		method, endpoint := "PUT", path+"_doc/"+id
		var body any = event.After
		if event.Operation == "UPDATE" {
			method, endpoint = "POST", path+"_update/"+id
			body = map[string]any{"doc": event.After, "doc_as_upsert": true}
		}
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		if err = s.request(ctx, method, endpoint, data); err != nil {
			return err
		}
	}
	return nil
}
