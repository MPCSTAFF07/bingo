# プレゼントビンゴ

招待リンクで参加する、スマホ対応のプレゼント抽選会用ビンゴです。サーバー1台で動き、Node.js 22以上があれば起動できます。

## 起動

```sh
git clone https://github.com/MPCSTAFF07/bingo.git
cd bingo
npm start
```

同じPCで動作確認するには [http://localhost:3000](http://localhost:3000) を開きます。

## 抽選会の進め方

1. イベント名を入力し、「ビンゴを作成」を押します。
2. 「参加リンクをコピー」で共有用URLを取得し、Discordなどで参加者へ送ります。「主催者用リンク」は自分の控えとして保存してください。
3. 参加者はリンクを開き、ニックネームを入力すると、5×5のカードを受け取れます。
4. 主催者が「ビンゴを開始」を押すと入室受付が締め切られます。「次の番号を引く」で1〜75の未抽選番号が1つ選ばれ、全員の画面に反映されます。
5. カードは自動でマークされ、縦・横・斜めのラインでビンゴになります。同じ回で達成した人は同順位になります。「抽選を終了」で結果を確定します。75球すべてを引くと自動で終了します。

景品がある場合は、主催者画面の「プレゼントの設定」で景品名・個数・写真を登録します。写真（JPG・PNG・WebP、元ファイル12MB以下）はブラウザで縮小して保存されます。景品の編集はビンゴ開始前に行えます。ビンゴを達成すると、残っている景品1個ごとに同じ確率で抽選します。同じ回に複数人が達成したときは、その中で景品を引く順番もランダムに決まります。各参加者の景品は1回だけ確定し、当選者は自分のカード下で確認できます。

デジタルギフトは、主催者画面の当選者一覧から「景品リンク」を開き、購入先が発行したその人用のURLを保存します。「リンクをコピー」でDiscordのDMやメールに貼り付けられます。登録したURLは主催者画面から確認できます。

1ルームにつき250人まで入室できます。同じブラウザで参加リンクを開き直すと、発行済みのカードが表示されます。参加者には同じブラウザでの再入室を案内してください。ニックネーム参加のため、別端末や別ブラウザからの複数参加は主催者が参加者一覧で確認できます。

## 新規EC2で公開する

1. AWSのEC2で **Amazon Linux 2023** または **Ubuntu Server 24.04 LTS** の64-bit x86を選択し、`t3.micro`、ストレージは `gp3 12 GiB` を初期設定にします。パブリックIPv4を有効にし、セキュリティグループでTCP 80・443は公開、TCP 22は「マイIP」のみにします。
2. DNSで `bingo.eggkingdom.com` のAレコードをEC2のパブリックIPv4に向けます。停止・起動後も同じIPを使う場合は、EC2にElastic IPを割り当て、そのIPでAレコードを設定します。
3. 初回はPowerShellなどから `ssh -i ".\bingo-ec2.pem" ec2-user@EC2_PUBLIC_IPV4` で接続します。UbuntuのSSHユーザー名は `ubuntu` です。鍵ファイル名とIPアドレスはEC2の設定に合わせて置き換えてください。EC2上で以下を実行します。

```sh
(
  set -e
  . /etc/os-release
  case "$ID:$VERSION_ID" in
    amzn:2023) sudo dnf install -y git ;;
    ubuntu:24.04) sudo apt-get update && sudo apt-get install -y git ;;
    *) printf '対応OSはAmazon Linux 2023とUbuntu 24.04 LTSです。\n' >&2; exit 1 ;;
  esac
  bingo_dir="$HOME/bingo"
  if [ -d "$bingo_dir/.git" ]; then
    git -C "$bingo_dir" pull --ff-only
  else
    git clone https://github.com/MPCSTAFF07/bingo.git "$bingo_dir"
  fi
  cd "$bingo_dir"
  sudo bash deploy/install-ec2.sh bingo.eggkingdom.com
  sudo bash deploy/enable-https.sh bingo.eggkingdom.com
)
```

EC2内のHTTPS確認で `{"requiresCreateKey":true}` が返ったら、手元のPCやスマホから [https://bingo.eggkingdom.com](https://bingo.eggkingdom.com) を開き、次のコマンドで表示した主催者用の作成キーを入力します。参加者に共有するのは、ルームを作成したあとに発行される「参加リンク」です。

```sh
sudo sed -n 's/^BINGO_CREATE_KEY=//p' /etc/present-bingo.env
```

EC2の設定では、アプリはローカルの `127.0.0.1:18795` で待ち受け、Nginx経由で公開します。ルームは `/var/lib/present-bingo` に保存され、EC2内でサービスを再起動しても復元できます。動作ログは `sudo journalctl -u present-bingo -n 60 --no-pager` で確認できます。

更新時はクローンした `bingo` ディレクトリで `git pull --ff-only && sudo bash deploy/install-ec2.sh bingo.eggkingdom.com` を実行します。作成キー、発行済みのルーム、HTTPS設定は引き継がれます。

HTTPS設定では、認証ファイルのパスだけをHTTPで配信してから証明書を発行します。Let’s Encryptからアクセスできない場合は、DNSのAレコード、EC2のセキュリティグループでのTCP 80番、プロキシ側のHTTPS転送設定を確認してください。

## インターネットから参加できるようにする

VPSなどでNode.jsを起動し、公開HTTPSのURLで主催者画面を開いてください。そのURLと同じドメインの参加リンクが発行されます。ビンゴの進行を同期するNode.jsサーバーが必要です。

| 環境変数 | 既定値 | 用途 |
| --- | --- | --- |
| `PORT` | `3000` | Node.jsの待受ポート |
| `HOST` | `0.0.0.0` | Nginxと同じサーバーで動かす場合は `127.0.0.1` |
| `BINGO_DATA_DIR` | リポジトリ内の `data/` | ルームを永続化するディレクトリ。サーバー再起動後も同じパスを使用 |
| `BINGO_CREATE_KEY` | 空欄 | 設定するとルーム作成にキーが必要。参加者はリンクだけで入室可能 |
| `BINGO_SECURE_COOKIES` | `0` | HTTPSで公開する場合は `1` |

Nginxを使う場合は、HTTPSの `server` ブロックに次の設定を追加します。アプリはドメイン直下で動かします。

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 60s;
}
```

データディレクトリは単一のNode.jsプロセスで使用してください。運用時はこのディレクトリをバックアップしてください。

## テスト

```sh
npm test
```
