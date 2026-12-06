#!/usr/bin/env bash
set -euo pipefail

domain=${1:-bingo.eggkingdom.com}
if (( EUID != 0 )); then
    printf 'sudo bash deploy/enable-https.sh bingo.eggkingdom.com を実行してください。\n' >&2
    exit 1
fi
if [[ ! "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]]; then
    printf '公開用のドメイン名を確認してください。\n' >&2
    exit 1
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
site=/etc/nginx/conf.d/present-bingo.conf
if ! grep -Fq "server_name $domain;" "$site"; then
    printf '先に sudo bash deploy/install-ec2.sh %s を実行してください。\n' "$domain" >&2
    exit 1
fi

work_dir=$(mktemp -d)
probe=
trap '[[ -z "$probe" ]] || rm -f -- "$probe"; rm -rf -- "$work_dir"' EXIT

webroot=/var/www/present-bingo-acme
challenge_dir="$webroot/.well-known/acme-challenge"
install -d -m 755 "$webroot" "$webroot/.well-known" "$challenge_dir"

apply_site() {
    cp -p -- "$site" "$work_dir/previous.conf"
    install -m 644 "$1" "$site"
    if nginx -t && systemctl reload nginx; then
        return
    fi
    install -m 644 "$work_dir/previous.conf" "$site"
    nginx -t && systemctl reload nginx
    return 1
}

sed "s/__BINGO_DOMAIN__/$domain/g" deploy/present-bingo.nginx > "$work_dir/http.conf"
sed "s/__BINGO_DOMAIN__/$domain/g" deploy/present-bingo-tls.nginx > "$work_dir/tls.conf"
cert_dir="/etc/letsencrypt/live/$domain"
if [[ ! -s "$cert_dir/privkey.pem" ]] || ! openssl x509 -checkend 86400 -noout -in "$cert_dir/fullchain.pem" > /dev/null; then
    cp -- "$work_dir/http.conf" "$work_dir/challenge.conf"
    if [[ -s "$cert_dir/fullchain.pem" && -s "$cert_dir/privkey.pem" ]]; then
        cat "$work_dir/tls.conf" >> "$work_dir/challenge.conf"
    fi
    apply_site "$work_dir/challenge.conf"
    probe=$(mktemp "$challenge_dir/bingo-check-XXXXXXXX")
    printf '%s' "${probe##*/}" > "$probe"
    chmod 644 "$probe"
    probe_url="http://$domain/.well-known/acme-challenge/${probe##*/}"
    local_body=$(curl -fsS --noproxy '*' --max-time 8 --resolve "$domain:80:127.0.0.1" "$probe_url" || true)
    if [[ "$local_body" != "${probe##*/}" ]]; then
        printf 'EC2内のNginxからACME確認ファイルを取得できませんでした。\n' >&2
        exit 1
    fi
    if public_body=$(curl -sS --noproxy '*' --max-time 5 "$probe_url"); then
        if [[ "$public_body" != "${probe##*/}" ]]; then
            printf '%s がACME確認ファイルを返しません。DNSとHTTP転送設定を確認してください。\n' "$domain" >&2
            curl -sSI --noproxy '*' --max-time 5 "$probe_url" >&2 || true
            exit 1
        fi
    else
        printf 'EC2から公開URLに接続できなかったため、Let’s Encrypt側で到達性を確認します。\n' >&2
    fi
    certbot certonly --webroot -w "$webroot" --cert-name "$domain" -d "$domain"
fi

cat "$work_dir/http.conf" "$work_dir/tls.conf" > "$work_dir/site.conf"
apply_site "$work_dir/site.conf"

hook=/etc/letsencrypt/renewal-hooks/deploy/present-bingo-reload-nginx
install -d -m 755 "$(dirname -- "$hook")"
printf '#!/bin/sh\nexec systemctl reload nginx\n' > "$work_dir/reload-nginx"
install -m 755 "$work_dir/reload-nginx" "$hook"
if systemctl cat certbot-renew.timer > /dev/null 2>&1; then
    systemctl enable --now certbot-renew.timer
elif systemctl cat certbot.timer > /dev/null 2>&1; then
    systemctl enable --now certbot.timer
fi

curl -fsS --noproxy '*' --max-time 10 --resolve "$domain:443:127.0.0.1" "https://$domain/api/config"
printf '\n'
