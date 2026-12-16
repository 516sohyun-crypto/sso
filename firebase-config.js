/* ============================================================
   쏘님 비서실 · Firebase Realtime Database 설정
   ------------------------------------------------------------
   Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹)의 firebaseConfig 값입니다.
   - databaseURL 이 채워져 있으면 '실시간 연동 모드' (onValue 구독 / push 저장)
   - 비어 있으면 자동으로 '미리보기 모드' (localStorage 저장)로 동작

   ※ 아래 값은 Firebase 웹 앱 공개 설정입니다 (비밀번호 아님).
     Realtime Database 접근 권한은 Firebase 콘솔의 규칙(Rules)으로 제어합니다.
   ============================================================ */
window.SSONIM_FIREBASE_CONFIG = {
  apiKey: "AIzaSyDGeErsD5xcl4ADy4wWW-yet9vZ_8Kcv3I",
  authDomain: "sso-daepyo.firebaseapp.com",
  databaseURL: "https://sso-daepyo-default-rtdb.firebaseio.com",
  projectId: "sso-daepyo",
  storageBucket: "sso-daepyo.firebasestorage.app",
  messagingSenderId: "606442482866",
  appId: "1:606442482866:web:4409519c83fafb6fcf6dab"
};
