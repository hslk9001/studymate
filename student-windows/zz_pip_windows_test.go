//go:build windows

package main

import (
	"fmt"
	"runtime"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var pGetProp = windows.NewLazySystemDLL("shell32.dll").NewProc("SHGetPropertyStoreForWindow")
var pClear = windows.NewLazySystemDLL("ole32.dll").NewProc("PropVariantClear")

type comObj struct{ vt *[8]uintptr }

func appID(h uintptr) string {
	iid := windows.GUID{Data1: 0x886d8eeb, Data2: 0x8cf2, Data3: 0x4446, Data4: [8]byte{0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99}}
	key := struct {
		g   windows.GUID
		pid uint32
	}{windows.GUID{Data1: 0x9F4C2855, Data2: 0x9F79, Data3: 0x4B39, Data4: [8]byte{0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3}}, 5}
	var o *comObj
	if r := call(pGetProp, h, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&o))); r != 0 || o == nil {
		return fmt.Sprintf("ERR %x", r)
	}
	defer syscall_(o.vt[2], uintptr(unsafe.Pointer(o)))
	var pv struct {
		vt uint16
		_  [6]byte
		p  *uint16
		_  uintptr
	}
	if r := syscall_(o.vt[5], uintptr(unsafe.Pointer(o)), uintptr(unsafe.Pointer(&key)), uintptr(unsafe.Pointer(&pv))); int32(r) < 0 {
		return fmt.Sprintf("ERR2 %x", r)
	}
	defer call(pClear, uintptr(unsafe.Pointer(&pv)))
	if pv.vt != 31 {
		return fmt.Sprintf("VT %d", pv.vt)
	}
	return windows.UTF16PtrToString(pv.p)
}

func TestZzList(t *testing.T) {
	_, list := collectWindows(0)
	for _, w := range list {
		fmt.Printf("WIN %q %q class=%q id=%q\n", w.Exe, w.Title, className(windows.HWND(w.Hwnd)), appID(uintptr(w.Hwnd)))
	}
}

var pFindEx = windows.NewLazySystemDLL("user32.dll").NewProc("FindWindowExW")
var pAcc = windows.NewLazySystemDLL("oleacc.dll").NewProc("AccessibleObjectFromWindow")
var pSysFree = windows.NewLazySystemDLL("oleaut32.dll").NewProc("SysFreeString")

func pageName(h uintptr) string {
	cls, _ := windows.UTF16PtrFromString("Chrome_RenderWidgetHostHWND")
	iid := windows.GUID{Data1: 0x618736e0, Data2: 0x3c3d, Data3: 0x11cf, Data4: [8]byte{0x81, 0x0c, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}}
	out := ""
	for c := call(pFindEx, h, 0, uintptr(unsafe.Pointer(cls)), 0); c != 0; c = call(pFindEx, h, c, uintptr(unsafe.Pointer(cls)), 0) {
		out += fmt.Sprintf("[vis=%v", windows.IsWindowVisible(windows.HWND(c)))
		var o *struct{ vt *[11]uintptr }
		if r := call(pAcc, c, 0xFFFFFFFC, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&o))); r != 0 || o == nil {
			out += fmt.Sprintf(" ERR %x]", r)
			continue
		}
		self := struct {
			vt  uint16
			_   [6]byte
			val int64
			_   int64
		}{vt: 3}
		var b *uint16
		r := syscall_(o.vt[10], uintptr(unsafe.Pointer(o)), uintptr(unsafe.Pointer(&self)), uintptr(unsafe.Pointer(&b)))
		out += fmt.Sprintf(" r=%x name=%q]", r, windows.UTF16PtrToString(b))
		call(pSysFree, uintptr(unsafe.Pointer(b)))
		syscall_(o.vt[2], uintptr(unsafe.Pointer(o)))
	}
	return out
}

func TestZzName(t *testing.T) {
	runtime.LockOSThread()
	_ = windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED)
	for i := 0; i < 4; i++ {
		_, list := collectWindows(0)
		for _, w := range list {
			s := time.Now()
			fmt.Printf("WIN %q %s %v\n", w.Title, pageName(uintptr(w.Hwnd)), time.Since(s))
		}
		time.Sleep(700 * time.Millisecond)
	}
}
