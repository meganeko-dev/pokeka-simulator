// Supabase 接続設定の雛形。
// 使い方: このファイルを js/config.js にコピーし、自分の Supabase プロジェクトの
// Project URL と anon key を記入してください（config.js は .gitignore で除外されます）。
// anon key はブラウザに公開される前提のキーです（アクセス制御は Supabase 側の
// Row Level Security で行います）。service_role キーは絶対に書かないでください。
window.POKEKA_SUPABASE = {
  url: '',      // 例: 'https://xxxxxxxxxxxx.supabase.co'
  anonKey: ''   // Publishable key（旧 anon public key）: 'sb_publishable_...' 。Secret keys は絶対に入れない
};
