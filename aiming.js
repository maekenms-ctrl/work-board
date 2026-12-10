/* エイミング工数表（参考データ）2026-11-14（12/11：2027年1月の価格改定に入れ替え）
 * WSG 株式会社の価格表から（国産車・輸入車とも 2027.01 版）。
 * 工数 ＝ 標準価格（税別）÷ レート（国産車 7,800円・輸入車 9,000円。12/11：2027年1月の価格で、すべて小数点第一位で割り切れるレート）。
 * 作業ボード（作業箇所でエイミングを選んだとき）と見積りツールの両方から開く。
 * 使い方：ARK_AIMING.open()  ／ ARK_AIMING.open({tab:'imp'})
 */
(function(){
  var RATE = { dom: 7800, imp: 9000 };
  // [メーカー, ASV通称, システム名, 作業名称, 標準価格(税別), センサー箇所]
  var DOM = [
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', '前方認識カメラ', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', '前方レーダーセンサー', 'フロントミリ波レーダーエーミング', 15600, 'フロントバンパー'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'クリアランスウォーニング', 'フロントソナーエーミング', 17940, 'フロントバンパー'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', '前側方レーダーセンサー', 'フロントサイドレーダー(左)エーミング', 15600, 'フロントバンパー'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', '前側方レーダーセンサー', 'フロントサイドレーダー(右)エーミング', 15600, 'フロントバンパー'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'パノラミックビューモニター', '全方位カメラ(前)エーミング', 15600, 'フロントバンパー'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'ブラインドスポットモニター', 'リヤサイドレーダー(左)エーミング', 15600, 'リヤバンパー・リヤゲート'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'ブラインドスポットモニター', 'リヤサイドレーダー(右)エーミング', 15600, 'リヤバンパー・リヤゲート'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'クリアランスウォーニング', 'リヤソナーエーミング', 17940, 'リヤバンパー・リヤゲート'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'パノラミックビューモニター', '全方位カメラ(後)エーミング', 15600, 'リヤバンパー・リヤゲート'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'パノラミックビューモニター', '全方位カメラ(左)エーミング', 15600, 'サイドミラー左右'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'パノラミックビューモニター', '全方位カメラ(右)エーミング', 15600, 'サイドミラー左右'],
    ['トヨタ・レクサス', 'Toyota Safety Sense（トヨタセーフティセンス）', 'パノラミックビューモニター', '全方位カメラ(全周囲)エーミング', 39000, 'その他'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'レーンカメラ', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'レーザー／レーダー', 'フロントミリ波レーダーエーミング', 19500, 'フロントバンパー'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(前)エーミング タイプA', 13260, 'フロントバンパー'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(前)エーミング タイプB', 19500, 'フロントバンパー'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(後)エーミング タイプA', 13260, 'リヤバンパー・リヤゲート'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(後)エーミング タイプB', 19500, 'リヤバンパー・リヤゲート'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(左)エーミング タイプA', 13260, 'サイドミラー左右'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(左)エーミング タイプB', 19500, 'サイドミラー左右'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(右)エーミング タイプA', 13260, 'サイドミラー左右'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(右)エーミング タイプB', 19500, 'サイドミラー左右'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(全周囲)エーミング タイプA', 35880, 'その他'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'アラウンドビューモニター', '全方位カメラ(全周囲)エーミング タイプB', 49140, 'その他'],
    ['日産', '360°セーフティアシスト（全方位運転支援システム）', 'セキュリティゲートウェイ', 'ロック解除', 7800, 'その他'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', 'シティブレーキアクティブシステム', 'フロントレーザーレーダーエーミング', 13260, 'フロントガラス'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', '運転支援システム', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', '運転支援システム', 'フロントミリ波レーダーエーミング', 16380, 'フロントバンパー'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', 'マルチビューカメラシステム', '全方位カメラ(前)エーミング', 13260, 'フロントバンパー'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', 'マルチビューカメラシステム', '全方位カメラ(後)エーミング', 13260, 'リヤバンパー・リヤゲート'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', 'マルチビューカメラシステム', '全方位カメラ(左)エーミング', 13260, 'サイドミラー左右'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', 'マルチビューカメラシステム', '全方位カメラ(右)エーミング', 13260, 'サイドミラー左右'],
    ['ホンダ', 'Honda SENSING（ホンダセンシング）', 'マルチビューカメラシステム', '全方位カメラ(全周囲)エーミング', 35880, 'その他'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'フォワードセンシングカメラ', 'フロントカメラエーミング', 16380, 'フロントガラス'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'マツダレーダークルーズコントロール', 'フロントミリ波レーダーエーミング', 15600, 'フロントバンパー'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'フロントレーダー', 'フロントミリ波レーダーエーミング（走行調整）', 19500, 'フロントバンパー'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'フロントレーダー・前方接近車検知システム', 'フロントレーダー＋フロントサイドレーダー左右エーミング（走行調整）', 19500, 'フロントバンパー'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', '360ビューモニターコントロール', '全方位カメラ(前)エーミング', 13260, 'フロントバンパー'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'ブラインドスポットモニタリング', 'リヤサイドレーダー(左)エーミング', 15600, 'リヤバンパー・リヤゲート'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'ブラインドスポットモニタリング', 'リヤサイドレーダー(右)エーミング', 15600, 'リヤバンパー・リヤゲート'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', 'ブラインドスポットモニタリング', 'リヤサイドレーダー左右エーミング（走行調整）', 19500, 'リヤバンパー・リヤゲート'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', '360ビューモニターコントロール', '全方位カメラ(後)エーミング', 13260, 'リヤバンパー・リヤゲート'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', '360ビューモニターコントロール', '全方位カメラ(左)エーミング', 13260, 'サイドミラー左右'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', '360ビューモニターコントロール', '全方位カメラ(右)エーミング', 13260, 'サイドミラー左右'],
    ['マツダ', 'i-ACTIVSENSE（アイ・アクティブセンス）', '360ビューモニターコントロール', '全方位カメラ(全周囲)エーミング', 35880, 'その他'],
    ['スバル', 'EyeSight（アイサイト）', 'アイサイト2・アイサイト3', 'フロントカメラエーミング（静止＋走行調整）', 35880, 'フロントガラス'],
    ['スバル', 'EyeSight（アイサイト）', '次世代アイサイト', 'フロントカメラエーミング（静止＋静止＋走行調整）', 38220, 'フロントガラス'],
    ['スバル', 'EyeSight（アイサイト）', '前側方レーダー', 'フロントサイドレーダー(左)エーミング', 16380, 'フロントバンパー'],
    ['スバル', 'EyeSight（アイサイト）', '前側方レーダー', 'フロントサイドレーダー(右)エーミング', 16380, 'フロントバンパー'],
    ['スバル', 'EyeSight（アイサイト）', '後側方レーダー', 'リヤサイドレーダー(左)エーミング', 16380, 'リヤバンパー'],
    ['スバル', 'EyeSight（アイサイト）', '後側方レーダー', 'リヤサイドレーダー(右)エーミング', 16380, 'リヤバンパー'],
    ['スバル', 'EyeSight（アイサイト）', '後退時ブレーキアシスト', 'リヤソナーエーミング', 13260, 'リヤバンパー'],
    ['三菱', 'e-Assist（イーアシスト）', 'フォワードコリジョンミティゲーションシステム', 'フロントレーザーレーダーエーミング', 15600, 'フロントガラス'],
    ['三菱', 'e-Assist（イーアシスト）', 'フォワードコリジョンミティゲーションシステム', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['三菱', 'e-Assist（イーアシスト）', 'レーン逸脱警報', 'フロントカメラエーミング（走行調整）', 19500, 'フロントガラス'],
    ['三菱', 'e-Assist（イーアシスト）', 'アダプティブクルーズコントロール', 'フロントミリ波レーダーエーミング（走行調整）', 19500, 'フロントバンパー'],
    ['三菱', 'e-Assist（イーアシスト）', 'ブラインドスポットウォーニング', 'リヤサイドレーダー(左)エーミング', 15600, 'リヤバンパー'],
    ['三菱', 'e-Assist（イーアシスト）', 'ブラインドスポットウォーニング', 'リヤサイドレーダー(右)エーミング', 15600, 'リヤバンパー'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'レーダーブレーキサポート', 'フロントレーザーレーダーエーミング', 13260, 'フロントガラス'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'デュアルセンサー', 'フロントカメラエーミング（静止＋走行調整）', 26520, 'フロントガラス'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'デュアルカメラ', 'フロントカメラエーミング（静止＋走行調整）', 35880, 'フロントガラス'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'デュアルセンサーⅡ', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'デュアルセンサー', 'フロントミリ波レーダーエーミング', 23400, 'フロントバンパー'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'デュアルセンサーⅡ', 'フロントミリ波レーダーエーミング', 15600, 'フロントバンパー'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', '全方位モニター', '全方位カメラ(前)エーミング', 13260, 'フロントバンパー'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', 'ソナー', 'リヤソナーエーミング', 13260, 'リヤバンパー・リヤゲート'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', '全方位モニター', '全方位カメラ(後)エーミング', 13260, 'リヤバンパー・リヤゲート'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', '全方位モニター', '全方位カメラ(左)エーミング', 13260, 'サイドミラー左右'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', '全方位モニター', '全方位カメラ(右)エーミング', 13260, 'サイドミラー左右'],
    ['スズキ', 'SUZUKI Safety Support（スズキセーフティサポート）', '全方位モニター', '全方位カメラ(全周囲)エーミング', 35880, 'その他'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'スマートアシスト2・スマートアシスト3', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', '次世代スマートアシスト', 'フロントカメラエーミング', 23400, 'フロントガラス'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'スマートアシスト・スマートアシスト2', 'フロントレーザーレーダーエーミング', 15600, 'フロントバンパー'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', '誤発進抑制機能', 'フロントソナーエーミング', 15600, 'フロントバンパー'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'パノラマモニター', '全方位カメラ(前)エーミング', 13260, 'フロントバンパー'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', '誤発進抑制機能', 'リヤソナーエーミング', 15600, 'リヤバンパー・リヤゲート'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'パノラマモニター', '全方位カメラ(後)エーミング', 13260, 'リヤバンパー・リヤゲート'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'パノラマモニター', '全方位カメラ(左)エーミング', 13260, 'サイドミラー左右'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'パノラマモニター', '全方位カメラ(右)エーミング', 13260, 'サイドミラー左右'],
    ['ダイハツ', 'Smart Assist（スマートアシスト）', 'パノラマモニター', '全方位カメラ(全周囲)エーミング', 35880, 'その他'],
    ['日野', 'プリクラッシュセーフティ', '前方画像認識センサー', 'フロントカメラエーミング', 19500, 'フロントガラス'],
    ['日野', 'プリクラッシュセーフティ', 'ドライビングサポート', 'フロントミリ波レーダーエーミング', 15600, 'フロントバンパー'],
    ['日野', 'プリクラッシュセーフティ', '誤発進抑制機能', 'フロントソナーエーミング', 16380, 'フロントバンパー'],
    ['ふそう', '衝突被害軽減ブレーキ', 'マルチファンクションカメラ（MPC）', 'フロントカメラエーミング', 16380, 'フロントガラス'],
    ['ふそう', '衝突被害軽減ブレーキ', 'レディオディレクションファインディング（RDF）', 'フロントミリ波レーダーエーミング', 15600, 'フロントバンパー'],
    ['いすゞ', 'プリクラッシュブレーキ', 'ビューアシストテクノロジー', 'フロントカメラエーミング', 23400, 'フロントガラス'],
    ['いすゞ', 'プリクラッシュブレーキ', 'ビューアシストテクノロジー', 'フロントミリ波レーダーエーミング', 15600, 'フロントバンパー']
  ];
  // [メーカー, センサー箇所, システム名, 作業名称, 標準価格(税別)]
  var IMP = [
    ['Alfa Romeo・FIAT', 'フロントガラス', 'ハプティカルレーンフィードバック（HALF）', 'フロントカメラエーミング', 27000],
    ['Alfa Romeo・FIAT', 'フロントバンパー', 'アダプティブクルーズコントロール（ACC）', 'フロントミリ波レーダーエーミング', 31500],
    ['Audi・Volkswagen', 'フロントガラス', 'フロントセンサードライバーアシスタンスシステム', 'フロントカメラエーミング', 27000],
    ['Audi・Volkswagen', 'フロントバンパー', 'アダプティブクルーズコントロール（ACC）', 'フロントミリ波レーダーエーミング', 31500],
    ['Audi・Volkswagen', 'フロントバンパー', 'アダプティブクルーズコントロール（ACC）', 'フロントサイドレーダー(左)エーミング', 22500],
    ['Audi・Volkswagen', 'フロントバンパー', 'アダプティブクルーズコントロール（ACC）', 'フロントサイドレーダー(右)エーミング', 22500],
    ['Audi・Volkswagen', 'リヤバンパー', 'レーンチェンジアシスタント', 'リヤサイドレーダー(左)エーミング', 22500],
    ['Audi・Volkswagen', 'リヤバンパー', 'レーンチェンジアシスタント', 'リヤサイドレーダー(右)エーミング', 22500],
    ['BMW・MINI', 'フロントガラス', 'カメラベースドドライバーアシスタントシステム', 'フロントカメラエーミング（走行調整）', 31500],
    ['BMW・MINI', 'フロントバンパー', 'アダプティブクルーズコントロール（ACC）', 'フロントミリ波レーダーエーミング', 31500],
    ['BMW・MINI', 'フロントバンパー', 'ショートレンジレーダーセンサー', 'フロントサイドレーダー左右エーミング（走行調整）', 31500],
    ['BMW・MINI', 'リヤバンパー', 'ショートレンジレーダーセンサー', 'リヤサイドレーダー左右エーミング（走行調整）', 31500],
    ['BMW・MINI', 'その他', 'オールアラウンドビジョンカメラ', '全方位カメラエーミング（走行調整）', 31500],
    ['JAGUAR・LAND ROVER', 'フロントガラス', '画像処理モジュール（IPMA）', 'フロントカメラエーミング（走行調整）', 31500],
    ['JAGUAR・LAND ROVER', 'フロントバンパー', 'クルーズコントロールモジュール（CCM）', 'フロントミリ波レーダーエーミング（走行調整）', 31500],
    ['Mercedes-Benz', 'フロントガラス', 'マルチファンクションカメラ', 'フロントカメラエーミング', 27000],
    ['Mercedes-Benz', 'フロントガラス', 'マルチファンクションカメラ', 'フロントカメラエーミング（静止＋走行調整）', 41400],
    ['Mercedes-Benz', 'フロントバンパー', 'ディストロニック（DTR）', 'フロントミリ波レーダーエーミング（走行調整）', 31500],
    ['Mercedes-Benz', 'リヤバンパー', 'レフト＆ライトリアショートレンジレーダー', 'リヤサイドレーダー左右エーミング（走行調整）', 31500],
    ['Mercedes-Benz', 'その他', '360カメラ', '全方位カメラエーミング（走行調整）', 31500],
    ['PEUGEOT・CITROËN・DS', 'フロントガラス', 'マルチファンクションビデオカメラ（CMF）', 'フロントカメラエーミング（走行調整）', 31500],
    ['PEUGEOT・CITROËN・DS', 'フロントバンパー', '車間距離アシスト（VDA）', 'フロントミリ波レーダーエーミング（走行調整）', 31500],
    ['PORSCHE', 'フロントガラス', 'アシスタンスシステム（LDW）', 'フロントカメラエーミング', 27000],
    ['PORSCHE', 'フロントバンパー', 'アダプティブクルーズコントロール（ACC）', 'フロントミリ波レーダーエーミング', 31500],
    ['PORSCHE', 'リヤバンパー', 'レーンチェンジアシスト', 'リヤサイドレーダー(左)エーミング', 22500],
    ['PORSCHE', 'リヤバンパー', 'レーンチェンジアシスト', 'リヤサイドレーダー(右)エーミング', 22500],
    ['RENAULT', 'フロントガラス', 'フロントカメラ', 'フロントカメラエーミング', 27000],
    ['RENAULT', 'フロントバンパー', 'フロントレーダー', 'フロントミリ波レーダーエーミング（走行調整）', 31500],
    ['VOLVO', 'フロントガラス', 'フォワードルッキングカメラ2（FLC2）', 'フロントカメラエーミング', 27000],
    ['VOLVO', 'フロントガラス', '広角ビジョンモジュール（WAM）', 'フロントカメラエーミング（走行調整）', 31500],
    ['VOLVO', 'フロントバンパー', 'フォワードルッキングレーダー（FLR）', 'フロントミリ波レーダーエーミング（走行調整）', 31500],
    ['VOLVO', 'その他', 'ワイドアングルビジョンモジュール（WAM）', '全方位カメラエーミング（走行調整）', 31500]
  ];
  function hrs(p, tab){ if(p == null) return null; return Math.round(p / RATE[tab] * 100) / 100; }
  function fmtH(h){ return h == null ? '準備中' : (String(h).replace(/\.?0+$/, '') || '0') + ' h'; }
  function yen(p){ return p == null ? '準備中' : p.toLocaleString('ja-JP') + '円'; }
  function e(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  var CSS = '.aim-ov{position:fixed;inset:0;z-index:40000;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:12px;}'
    + '.aim-box{background:#16181d;color:#f1f3f4;border:2px solid #e4ff1a;border-radius:14px;width:min(980px,100%);max-height:calc(100vh - 24px);display:flex;flex-direction:column;font-family:inherit;}'
    + '.aim-hd{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #33373f;flex-wrap:wrap;}'
    + '.aim-hd h3{margin:0;font-size:17px;flex:1 1 auto;}'
    + '.aim-x{background:#2a2e36;color:#fff;border:1px solid #444;border-radius:8px;padding:6px 12px;font-weight:700;cursor:pointer;font-family:inherit;}'
    + '.aim-tabs{display:flex;gap:6px;padding:10px 14px 0;}'
    + '.aim-tab{flex:1;min-height:40px;border-radius:10px;border:2px solid #33373f;background:#23262d;color:#9aa0aa;font-weight:800;font-size:15px;cursor:pointer;font-family:inherit;}'
    + '.aim-tab.on{background:#e4ff1a;border-color:#e4ff1a;color:#111;}'
    + '.aim-tools{display:flex;gap:6px;flex-wrap:wrap;padding:10px 14px;}'
    + '.aim-tools input{flex:1 1 200px;min-height:38px;border-radius:8px;border:1px solid #444;background:#0f1115;color:#fff;padding:0 10px;font-size:15px;font-family:inherit;}'
    + '.aim-mk{display:flex;gap:5px;flex-wrap:wrap;padding:0 14px 8px;}'
    + '.aim-mk button{padding:5px 10px;border-radius:8px;border:1px solid #444;background:#23262d;color:#ddd;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;}'
    + '.aim-mk button.on{border-color:#e4ff1a;color:#e4ff1a;background:#2b3008;}'
    + '.aim-note{padding:0 14px 8px;font-size:12px;color:#9aa0aa;line-height:1.5;}'
    + '.aim-list{overflow:auto;padding:0 14px 14px;}'
    + '.aim-g{margin-top:10px;font-weight:800;color:#e4ff1a;font-size:14px;border-bottom:1px solid #33373f;padding-bottom:3px;}'
    + '.aim-r{display:grid;grid-template-columns:1fr auto;gap:2px 12px;padding:8px 2px;border-bottom:1px solid #2a2e36;}'
    + '.aim-r .s{font-weight:700;font-size:14px;line-height:1.35;}'
    + '.aim-r .m{font-size:12.5px;color:#c9ccd3;line-height:1.4;}'
    + '.aim-r .c{font-size:11.5px;color:#8a8f98;line-height:1.4;}'
    + '.aim-r .h{grid-row:1/span 3;grid-column:2;text-align:right;align-self:center;}'
    + '.aim-r .h b{display:block;font-size:20px;color:#34d399;white-space:nowrap;}'
    + '.aim-r .h span{font-size:12px;color:#9aa0aa;white-space:nowrap;}'
    + '.aim-r.na .h b{color:#9aa0aa;font-size:15px;}'
    + '.aim-empty{padding:20px;text-align:center;color:#9aa0aa;}';
  var st = { tab: 'dom', mk: '', q: '' };
  function list(){ return st.tab === 'dom' ? DOM : IMP; }
  function makers(){ var a = []; list().forEach(function(r){ if(a.indexOf(r[0]) < 0) a.push(r[0]); }); return a; }
  function rowHtml(r){
    var h = hrs(r[4], st.tab), sub;
    if(st.tab === 'dom') sub = '<div class="m">' + e(r[3]) + (r[1] ? '　／　' + e(r[1]) : '') + '</div>' + (r[5] ? '<div class="c">センサー箇所：' + e(r[5]) + '</div>' : '<div class="c"></div>');
    else sub = '<div class="m">' + e(r[3]) + '</div><div class="c">センサー箇所：' + e(r[1]) + '</div>';
    return '<div class="aim-r' + (h == null ? ' na' : '') + '"><div class="s">' + e(r[2]) + '</div>' + sub + '<div class="h"><b>' + fmtH(h) + '</b><span>' + yen(r[4]) + '</span></div></div>';
  }
  function paint(box){
    var q = st.q.trim().toLowerCase(), rows = list().filter(function(r){
      if(st.mk && r[0] !== st.mk) return false;
      if(!q) return true;
      return r.join(' ').toLowerCase().indexOf(q) >= 0;
    });
    box.querySelectorAll('.aim-tab').forEach(function(b){ b.classList.toggle('on', b.dataset.t === st.tab); });
    box.querySelector('.aim-mk').innerHTML = '<button type="button" data-m=""' + (st.mk ? '' : ' class="on"') + '>すべて</button>' + makers().map(function(m){ return '<button type="button" data-m="' + e(m) + '"' + (st.mk === m ? ' class="on"' : '') + '>' + e(m) + '</button>'; }).join('');
    box.querySelector('.aim-note').textContent = '工数 ＝ 標準価格（税別）÷ ' + RATE[st.tab].toLocaleString('ja-JP') + '円（' + (st.tab === 'dom' ? '国産車' : '輸入車') + '）。WSG株式会社の価格表（2027年1月版）から。参考の値です。';
    var html = '', last = null;
    rows.forEach(function(r){ if(r[0] !== last){ html += '<div class="aim-g">' + e(r[0]) + '</div>'; last = r[0]; } html += rowHtml(r); });
    box.querySelector('.aim-list').innerHTML = html || '<div class="aim-empty">見つかりませんでした</div>';
  }
  function open(opt){
    opt = opt || {};
    if(opt.tab === 'dom' || opt.tab === 'imp') st.tab = opt.tab;
    st.mk = ''; st.q = opt.q || '';
    if(!document.getElementById('aim-css')){ var s = document.createElement('style'); s.id = 'aim-css'; s.textContent = CSS; document.head.appendChild(s); }
    var old = document.querySelector('.aim-ov'); if(old) old.remove();
    var ov = document.createElement('div'); ov.className = 'aim-ov';
    ov.innerHTML = '<div class="aim-box" role="dialog" aria-label="エイミング工数表"><div class="aim-hd"><h3>🎯 エイミング工数表（参考）</h3><button type="button" class="aim-x">✕ 閉じる</button></div>'
      + '<div class="aim-tabs"><button type="button" class="aim-tab" data-t="dom">国産車（÷7,800）</button><button type="button" class="aim-tab" data-t="imp">輸入車（÷9,000）</button></div>'
      + '<div class="aim-tools"><input type="search" placeholder="メーカー・システム名で探す（例：ミリ波、ACC）"></div>'
      + '<div class="aim-mk"></div><div class="aim-note"></div><div class="aim-list"></div></div>';
    document.body.appendChild(ov);
    var box = ov.querySelector('.aim-box'), inp = ov.querySelector('input');
    inp.value = st.q;
    ov.addEventListener('click', function(ev){
      var t = ev.target;
      if(t === ov || t.closest('.aim-x')){ ov.remove(); return; }
      var tb = t.closest('.aim-tab'); if(tb){ st.tab = tb.dataset.t; st.mk = ''; paint(box); return; }
      var mb = t.closest('.aim-mk button'); if(mb){ st.mk = mb.dataset.m; paint(box); }
    });
    inp.addEventListener('input', function(){ st.q = inp.value; paint(box); });
    document.addEventListener('keydown', function k(ev){ if(ev.key === 'Escape'){ ov.remove(); document.removeEventListener('keydown', k); } });
    paint(box);
  }
  window.ARK_AIMING = { open: open, DOM: DOM, IMP: IMP, RATE: RATE, hours: hrs };
})();
