package guard

import (
	"sync"
	"time"
)

var processStart = time.Now()

// Clock: 동생이 윈도우 시계를 바꿔도 서버 시간으로 동작한다.
// Firestore 응답의 Date 헤더를 기준점으로 잡고, 그 뒤로는 단조 시계(시계를 바꿔도 안 변함)로 흐른 시간을 더한다.
type Clock struct {
	mu       sync.Mutex
	server   time.Time     // 기준점의 서버 시각
	monoAt   time.Duration // 기준점을 잡은 순간의 단조 시계
	offsetMs int64         // 서버 - 기기 (재시작 뒤 기준점이 없을 때 쓴다)
	has      bool
	sys      func() time.Time     // 기기 시계 (벽시계)
	mono     func() time.Duration // 단조 시계
}

func NewClock(savedOffsetMs int64) *Clock {
	return &Clock{
		offsetMs: savedOffsetMs,
		sys:      func() time.Time { return time.Now().Round(0) }, // Round(0): 벽시계만
		mono:     func() time.Duration { return time.Since(processStart) },
	}
}

func (c *Clock) OnServerTime(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.server = t
	c.monoAt = c.mono()
	c.has = true
	c.offsetMs = t.UnixMilli() - c.sys().UnixMilli()
}

func (c *Clock) estimate() time.Time {
	if c.has {
		return c.server.Add(c.mono() - c.monoAt)
	}
	return c.sys().Add(time.Duration(c.offsetMs) * time.Millisecond)
}

// Now: 기기 시계가 2분 넘게 틀리면 서버 기준 시각을 쓴다.
func (c *Clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	sys := c.sys()
	est := c.estimate()
	if d := est.Sub(sys); d > 2*time.Minute || d < -2*time.Minute {
		return est
	}
	return sys
}

// SkewSec: 기기 시계 - 서버 시각 (초)
func (c *Clock) SkewSec() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return (c.sys().UnixMilli() - c.estimate().UnixMilli()) / 1000
}

func (c *Clock) OffsetMs() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.has {
		return c.estimate().UnixMilli() - c.sys().UnixMilli()
	}
	return c.offsetMs
}
