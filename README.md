# 토타디 2D 픽셀 — 실시간 2인 협동 멀티플레이 서버

피클 없이도 온투님과 아빠가 각자 아이폰 사파리·크롬으로 **같은 방 코드**에 들어가서 실시간으로 같이 토일렛을 소환해 협동 플레이할 수 있는 Node.js + Socket.io 서버 패키지예요.

*(보안상 온투님 전용 관리자 코드는 제거된 일반 플레이용 빌드입니다.)*

## 1) 무료 호스팅으로 외부 공개 주소 만들기 (Render 추천 · 2분)
1. GitHub에 새 저장소(Repository)를 만들고 이 폴더의 파일들(`server.js`, `package.json`, `public/index.html`)을 그대로 올립니다.
2. [Render.com](https://render.com) 로그인 → **New + → Web Service** → 방금 만든 저장소 선택
3. 설정 확인:
   - **Runtime**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
4. **Deploy Web Service** 클릭!
5. 배포가 끝나면 나오는 `https://...onrender.com` 주소를 복사하세요!

## 2) 내 PC에서 바로 테스트하기
```bash
npm install
npm start
```
브라우저에서 `http://localhost:3000`으로 접속하면 됩니다.

## 3) 아빠랑 실시간 협동 플레이하는 방법
1. 배포된 `https://...` 주소를 **아빠랑 온투님이 각자 브라우저로 열기**
2. 오른쪽 아래 **`🌐 실시간 멀티`** 버튼 누르기
3. 한 명이 **방 만들기** → 뜬 **4자리 방 코드**를 다른 사람에게 공유
4. 다른 한 명이 **4자리 코드 입력 → 입장**
5. 방장이 **`▶ 같이 출격!`** 누르면 **동시에 같은 맵에서 전투 시작!**
6. 한 명이 소환한 토일렛은 **상대 화면에도 실시간으로 즉시 함께 출격**합니다!
