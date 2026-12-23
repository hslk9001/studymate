//go:build windows

package main

import (
	"log"
	"unsafe"

	"golang.org/x/sys/windows"
)

func zzLimited(tok windows.Token) windows.Token {
	var out windows.Token
	r, _, err := windows.NewLazySystemDLL("advapi32.dll").NewProc("CreateRestrictedToken").Call(uintptr(tok), 4, 0, 0, 0, 0, 0, 0, uintptr(unsafe.Pointer(&out)))
	if r == 0 {
		log.Printf("ZZ CreateRestrictedToken %v", err)
		return tok
	}
	sid, _ := windows.StringToSid("S-1-16-8192")
	l := windows.Tokenmandatorylabel{Label: windows.SIDAndAttributes{Sid: sid, Attributes: windows.SE_GROUP_INTEGRITY}}
	if err := windows.SetTokenInformation(out, windows.TokenIntegrityLevel, (*byte)(unsafe.Pointer(&l)), l.Size()); err != nil {
		log.Printf("ZZ integrity %v", err)
	}
	log.Printf("ZZ limited token, elevated=%v", out.IsElevated())
	return out
}
