//go:build !linux && !darwin

package sysinfo

import "lares/node/internal/proto"

// Unsupported platforms report only ncpu; numeric fields stay zero.
func (c *Collector) fill(s *proto.Sample) {}
