// Package elursdui implements SDUI_GATEWAY_VERSION 1 and Crypto v2
// (ADR-0227, ADR-0228, ADR-0229, ADR-0230, ADR-0232) in pure Go.
package elursdui

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// CompareUTF16 compares two strings by UTF-16 code units per RFC 8785 §3.2.3.
func CompareUTF16(a, b string) int {
	ua := utf16.Encode([]rune(a))
	ub := utf16.Encode([]rune(b))
	n := len(ua)
	if len(ub) < n {
		n = len(ub)
	}
	for i := 0; i < n; i++ {
		if ua[i] != ub[i] {
			if ua[i] < ub[i] {
				return -1
			}
			return 1
		}
	}
	if len(ua) < len(ub) {
		return -1
	}
	if len(ua) > len(ub) {
		return 1
	}
	return 0
}

// JCSStringify serializes a JSON-compatible Go value strictly per RFC 8785 (JCS).
func JCSStringify(v any) (string, error) {
	var buf bytes.Buffer
	if err := writeJCS(&buf, v); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func writeJCS(buf *bytes.Buffer, v any) error {
	if v == nil {
		buf.WriteString("null")
		return nil
	}
	switch x := v.(type) {
	case bool:
		if x {
			buf.WriteString("true")
		} else {
			buf.WriteString("false")
		}
		return nil
	case string:
		writeJCSString(buf, x)
		return nil
	case json.Number:
		f, err := x.Float64()
		if err != nil {
			return err
		}
		return writeJCSFloat(buf, f)
	case float64:
		return writeJCSFloat(buf, x)
	case float32:
		return writeJCSFloat(buf, float64(x))
	case int:
		return writeJCSFloat(buf, float64(x))
	case int64:
		return writeJCSFloat(buf, float64(x))
	case int32:
		return writeJCSFloat(buf, float64(x))
	case uint:
		return writeJCSFloat(buf, float64(x))
	case uint64:
		return writeJCSFloat(buf, float64(x))
	case []any:
		buf.WriteByte('[')
		for i, item := range x {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writeJCS(buf, item); err != nil {
				return err
			}
		}
		buf.WriteByte(']')
		return nil
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			return CompareUTF16(keys[i], keys[j]) < 0
		})
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeJCSString(buf, k)
			buf.WriteByte(':')
			if err := writeJCS(buf, x[k]); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
		return nil
	default:
		// Normalize arbitrary structs/typed slices through JSON into generic tree.
		raw, err := json.Marshal(x)
		if err != nil {
			return err
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		var generic any
		if err := dec.Decode(&generic); err != nil {
			return err
		}
		return writeJCS(buf, generic)
	}
}

func writeJCSString(buf *bytes.Buffer, s string) {
	buf.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			buf.WriteString(`\"`)
		case '\\':
			buf.WriteString(`\\`)
		case '\b':
			buf.WriteString(`\b`)
		case '\t':
			buf.WriteString(`\t`)
		case '\n':
			buf.WriteString(`\n`)
		case '\f':
			buf.WriteString(`\f`)
		case '\r':
			buf.WriteString(`\r`)
		default:
			if r >= 0 && r < 0x20 {
				fmt.Fprintf(buf, `\u%04x`, r)
			} else {
				buf.WriteRune(r)
			}
		}
	}
	buf.WriteByte('"')
}

// writeJCSFloat formats IEEE 754 float64 matching ECMAScript Number::toString
// (RFC 8785 §3.2.2.3).
func writeJCSFloat(buf *bytes.Buffer, f float64) error {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return errors.New("JCS: non-finite number")
	}
	if f == 0 {
		buf.WriteByte('0')
		return nil
	}
	if f < 0 {
		buf.WriteByte('-')
		f = -f
	}
	// ECMAScript uses exponential notation when exponent < -6 or >= 21.
	if f >= 1e21 || f < 1e-6 {
		s := strconv.FormatFloat(f, 'e', -1, 64)
		// Strip leading zero in exponent: e+07 -> e+7, e-07 -> e-7
		idx := strings.IndexByte(s, 'e')
		if idx >= 0 && idx+2 < len(s) {
			sign := s[idx+1]
			expStr := strings.TrimLeft(s[idx+2:], "0")
			if expStr == "" {
				expStr = "0"
			}
			s = s[:idx+1] + string(sign) + expStr
		}
		buf.WriteString(s)
		return nil
	}
	buf.WriteString(strconv.FormatFloat(f, 'f', -1, 64))
	return nil
}

// DecodeJSONGeneric decodes JSON preserving numeric precision via json.Number.
func DecodeJSONGeneric(data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var out any
	if err := dec.Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}
