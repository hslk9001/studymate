//go:build windows

package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func zzOn(n string) bool {
	b, _ := os.ReadFile(filepath.Join(dataDir(), "zz"))
	return strings.Contains(string(b), n)
}

func zzLimited(tok windows.Token) windows.Token {
	var out windows.Token
	r, _, err := windows.NewLazySystemDLL("advapi32.dll").NewProc("CreateRestrictedToken").Call(uintptr(tok), 4, 0, 0, 0, 0, 0, 0, uintptr(unsafe.Pointer(&out)))
	if r == 0 {
		log.Printf("ZZ CreateRestrictedToken %v", err)
		return tok
	}
	if zzOn("high") {
		return out
	}
	u, _ := tok.GetTokenUser()
	owner := struct{ sid *windows.SID }{u.User.Sid}
	log.Printf("ZZ owner %v", windows.SetTokenInformation(out, windows.TokenOwner, (*byte)(unsafe.Pointer(&owner)), uint32(unsafe.Sizeof(owner))))
	sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;SY)(A;;GA;;;" + u.User.Sid.String() + ")")
	dacl, _, _ := sd.DACL()
	dd := struct{ acl *windows.ACL }{dacl}
	log.Printf("ZZ dacl %v %v", err, windows.SetTokenInformation(out, windows.TokenDefaultDacl, (*byte)(unsafe.Pointer(&dd)), uint32(unsafe.Sizeof(dd))))
	sid, _ := windows.StringToSid("S-1-16-8192")
	l := windows.Tokenmandatorylabel{Label: windows.SIDAndAttributes{Sid: sid, Attributes: windows.SE_GROUP_INTEGRITY}}
	if err := windows.SetTokenInformation(out, windows.TokenIntegrityLevel, (*byte)(unsafe.Pointer(&l)), l.Size()); err != nil {
		log.Printf("ZZ integrity %v", err)
	}
	log.Printf("ZZ limited token, elevated=%v", out.IsElevated())
	return out
}
