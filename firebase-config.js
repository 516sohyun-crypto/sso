/* ============================================================
   쏘님 비서실 · Firebase Realtime Database 설정
   ------------------------------------------------------------
   Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹)의 firebaseConfig 값을
   아래에 그대로 붙여넣으면 사이트가 자동으로 '실시간 연동 모드'로 동작합니다.

   - databaseURL 이 채워져 있으면 실시간 연동 모드 (onValue 구독 / push 저장)
   - 비어 있으면 자동으로 '미리보기 모드' (localStorage 저장)로 동작

   예시:
   window.SSONIM_FIREBASE_CONFIG = {
     apiKey: "AIzaSy...",
     authDomain: "my-office.firebaseapp.com",
     databaseURL: "https://my-office-default-rtdb.firebaseio.com",
     projectId: "my-office",
     storageBucket: "my-office.appspot.com",
     messagingSenderId: "1234567890",
     appId: "1:1234567890:web:abcdef123456"
   };
   ============================================================ */
window.SSONIM_FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  databaseURL: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};
