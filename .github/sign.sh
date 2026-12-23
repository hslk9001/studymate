#!/usr/bin/env bash
# 파일을 앱 서명 키(RSA)로 서명해 <파일>.sig (base64) 를 만들고, 앱에 든 공개키로 확인까지 한다.
# 쓰는 법: KEYSTORE_B64=… STORE_PASS=… KEY_ALIAS=… KEY_PASS=… sign.sh <파일> <공개키.pem>
set -euo pipefail
umask 077
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export P12_PASS=$(openssl rand -hex 16)
printf %s "$KEYSTORE_B64" | base64 -d > "$T/k.jks"
keytool -importkeystore -noprompt -srckeystore "$T/k.jks" -srcstorepass:env STORE_PASS -srcalias "$KEY_ALIAS" -srckeypass:env KEY_PASS \
  -destkeystore "$T/k.p12" -deststoretype pkcs12 -deststorepass:env P12_PASS -destkeypass:env P12_PASS 2>/dev/null
openssl pkcs12 -in "$T/k.p12" -passin env:P12_PASS -nocerts -nodes -out "$T/key.pem"
openssl dgst -sha256 -sign "$T/key.pem" -out "$T/sig" "$1"
openssl dgst -sha256 -verify "$2" -signature "$T/sig" "$1" || { echo "::error::서명 키가 $2 와 짝이 아니에요. 키를 바꿨다면 이 파일도 바꿔야 해요."; exit 1; }
base64 -w0 "$T/sig" > "$1.sig"
