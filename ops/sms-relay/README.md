# 직원 문자 중계 서버 (sms-relay, #264)

- 왜: 솔라피는 2026-11-11부터 문자 발송 키에 **허용 IP가 필수**인데, Vercel에는 고정 출구 IP가 없음 → 고정 IP 소형 서버(AWS Lightsail 서울)가 대신 보냄
- 흐름: 챗봇(Vercel) → `https://<고정IP>.sslip.io/v1/send` (공유 토큰) → 이 서버 → 솔라피. 결과 조회도 `/v1/list`로 같은 길
- 안전장치: 수신자·발신번호는 서버 설정으로 **고정**(요청의 번호는 무시) · 공유 토큰 없으면 401 · 시간당 60건 제한 · 조회 응답에 번호·본문 없음 · 프로그램은 127.0.0.1에서만 받고 HTTPS는 Caddy

## 서버 만들기 (AWS Lightsail, 사용자)
1. AWS 가입 → Lightsail 콘솔 → **Create instance**: 리전 **Seoul(ap-northeast-2)**, Linux/Unix · **OS Only · Ubuntu 24.04 LTS**, 플랜은 공인 IPv4가 있는 가장 작은 것
2. **Networking → Create static IP** → 방금 만든 서버에 연결(붙여 두면 무료)
3. 서버 **Networking → IPv4 Firewall**: SSH(22), HTTP(80), HTTPS(443)만 열기 (80은 HTTPS 인증서 발급용)
4. 솔라피 콘솔 **API Key 관리 → 허용 IP**에 이 고정 IP 추가

## 설치 (서버 브라우저 SSH에서)
```bash
sudo apt-get update && sudo apt-get install -y curl debian-keyring debian-archive-keyring apt-transport-https
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
sudo mkdir -p /opt/sms-relay && sudo useradd -r -s /usr/sbin/nologin smsrelay || true
# server.js를 /opt/sms-relay/server.js로 복사(저장소 ops/sms-relay/server.js)
```
- `/etc/sms-relay.env`(권한 600, 값은 서버에서 직접 입력 — 저장소·채팅에 적지 않음):
  `SOLAPI_API_KEY`, `SOLAPI_API_SECRET`, `SOLAPI_SENDER`, `STAFF_TO`(담당자 번호), `RELAY_TOKEN`(`openssl rand -hex 32`)
- `sms-relay.service`를 `/etc/systemd/system/`에, `Caddyfile`의 `<고정IP>`를 바꿔 `/etc/caddy/Caddyfile`에 두고:
  `sudo systemctl daemon-reload && sudo systemctl enable --now sms-relay && sudo systemctl reload caddy`
- 확인: `curl https://<고정IP>.sslip.io/health` → `{"ok":true,"ops":false}`(개발자 장애 번호 `OPS_TO`를 넣으면 `ops:true`)

## 개발자 장애 문자(#287 — 손님 접수 문자와 분리)
- `/etc/sms-relay.env`에 `OPS_TO`(개발자 번호 — 출시 직전 사용자가 서버에서 직접 입력), 선택 `MAX_OPS_PER_HOUR`(기본 6)·`MAX_OPS_PER_DAY`(기본 20) — 손님 접수 문자 한도 `MAX_PER_HOUR`와 따로 셈
- 장애 문자 보낸 시각은 `OPS_STATE_FILE`(서비스 파일이 `/var/lib/sms-relay/ops-sent.json`로 지정)에 보내기 전에 저장 → 재시작해도 상한 유지. 저장이 안 되면 장애 문자는 503으로 보내지 않음
- 챗봇이 `purpose: "ops"`로 보낸 문자만 `OPS_TO`로 감. 요청의 번호는 무시. `OPS_TO`나 `OPS_STATE_FILE`이 없으면 장애 문자는 400으로 거절(접수 담당 번호로 보내지 않음)
- 반영 순서(각각 별도 승인): ① 이 서버 코드 갱신·재시작 → ② `OPS_TO` 입력·재시작 → `/health`가 `ops:true` → ③ Vercel `OPS_ALERT=sms` → 새 배포
  - 챗봇은 `/health`가 `ops:true`일 때만 장애 문자를 보냄 — 순서가 바뀌어도 예전 서버로 장애 문자가 나가 접수 담당 번호로 가는 일은 없음(보드에 실패로 기록)

## 챗봇 쪽 설정 (Vercel 환경변수 — 운영 변경은 별도 승인)
- `SMS_RELAY_URL=https://<고정IP>.sslip.io`, `SMS_RELAY_TOKEN=<서버와 같은 토큰>`
- `OPS_ALERT=sms`: 개발자 장애 문자 켬(없으면 장애는 보드 `ops_alerts`에 기록만). 장애 알림은 Slack을 쓰지 않음 — `SLACK_WEBHOOK_QUOTE`는 더 이상 읽지 않음
- 중계 모드에서는 Vercel에 솔라피 키·담당자 번호를 두지 않음(서버에만)

## 운영
- 로그: `journalctl -u sms-relay -n 50` (번호·본문은 남기지 않음)
- 토큰 바꾸기: 서버 env와 Vercel 값을 같이 바꾸고 `sudo systemctl restart sms-relay`
- 담당자 번호 바꾸기: 서버 env의 `STAFF_TO`만 바꾸고 재시작
- 담당자 여러 명(12-18, 매니저 3명): `STAFF_TO=01000000001,01000000002,01000000003`처럼 쉼표로 이어 적음(하이픈·공백 허용, 휴대폰 번호만, 최대 5명, 중복은 한 번)
  - 받는 사람마다 따로 보냄. 챗봇에 돌려주는 결과는 **첫 번호** 것 → 보드 문자 결과(수신 완료·직접 확인)도 첫 번호 기준. 첫 번호는 늘 받는 사람으로
  - 나머지 번호 실패는 로그에 건수만(`staff extra send failed: 1/2`). 시간당 한도는 접수 건 단위(받는 사람 수로 곱하지 않음), 솔라피 요금은 받는 사람 수만큼
  - 휴대폰 번호(01로 시작) 아닌 값만 있으면 서버가 시작하지 않음 → 재시작 뒤 `systemctl status`로 확인
- 서버 코드 바꾸기: 저장소 `ops/sms-relay/server.js` 내용을 `/opt/sms-relay/server.js`에 덮어쓰고(이전 파일은 `server.js.bak`으로 남김) `sudo systemctl restart sms-relay` → `curl https://<고정IP>.sslip.io/health`
