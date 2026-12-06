#!/usr/bin/env bash
set -euo pipefail

if (( EUID != 0 )); then
    printf 'sudo bash deploy/install-ec2.sh bingo.eggkingdom.com を実行してください。\n' >&2
    exit 1
fi

domain=${1:-bingo.eggkingdom.com}
if [[ ! "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]]; then
    printf '公開用のドメイン名を確認してください。\n' >&2
    exit 1
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
. /etc/os-release
case "$ID:$VERSION_ID" in
    amzn:2023)
        dnf install -y ca-certificates openssl nginx certbot python3-certbot-nginx nodejs24
        node_binary=/usr/bin/node-24
        ;;
    ubuntu:24.04)
        export DEBIAN_FRONTEND=noninteractive
        apt-get update
        apt-get install -y ca-certificates curl openssl nginx certbot python3-certbot-nginx
        node_binary=/usr/bin/node
        if ! "$node_binary" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)' 2>/dev/null; then
            node_setup=$(mktemp)
            trap 'rm -f -- "$node_setup"' EXIT
            curl -fsSL https://deb.nodesource.com/setup_24.x -o "$node_setup"
            bash "$node_setup"
            apt-get install -y nodejs
            rm -f -- "$node_setup"
            trap - EXIT
        fi
        ;;
    *)
        printf '%sで実行されました。対応OSはAmazon Linux 2023とUbuntu 24.04 LTSです。\n' "${PRETTY_NAME:-$ID}" >&2
        exit 1
        ;;
esac
"$node_binary" -e 'if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Node.js 22+ is required")'

app_dir=/opt/present-bingo
install -d -m 755 "$app_dir/src" "$app_dir/public"
ln -sfn -- "$node_binary" "$app_dir/node"
install -m 644 package.json "$app_dir/"
install -m 644 src/bingo.js src/server.js "$app_dir/src/"
install -m 644 public/app.js public/index.html public/style.css "$app_dir/public/"

env_file=/etc/present-bingo.env
if [[ ! -e "$env_file" ]]; then
    create_key=$(openssl rand -hex 24)
    (umask 077; printf 'BINGO_CREATE_KEY=%s\n' "$create_key" > "$env_file")
fi

install -m 644 deploy/present-bingo.service /etc/systemd/system/present-bingo.service
systemctl daemon-reload
systemctl enable present-bingo.service
systemctl restart present-bingo.service
config=$(curl -fsS --retry 3 --retry-connrefused --max-time 5 http://127.0.0.1:18795/api/config)
systemctl is-active --quiet present-bingo.service
if [[ "$config" != '{"requiresCreateKey":true}' ]]; then
    printf '主催者用の作成キーを確認してください。\n' >&2
    exit 1
fi

nginx_site=/etc/nginx/conf.d/present-bingo.conf
if [[ ! -e "$nginx_site" ]]; then
    sed "s/__BINGO_DOMAIN__/$domain/g" deploy/present-bingo.nginx > "$nginx_site"
    if ! nginx -t; then
        rm -- "$nginx_site"
        exit 1
    fi
else
    nginx -t
fi
systemctl enable nginx
systemctl reload-or-restart nginx
curl -fsS --max-time 5 --resolve "$domain:80:127.0.0.1" "http://$domain/api/config" > /dev/null

printf 'HTTPSを設定するには sudo certbot --nginx -d %s --redirect を実行してください。\n' "$domain"
