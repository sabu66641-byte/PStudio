# PStudio A〜C Foundation Audit — 2026-12-05

この文書はA. PS言語・コンパイラ、B. エディター・開発体験、C. 2Dエンジンの現状監査と改善順序を定める。既存機能の存在と商用品質の達成を区別し、未検証項目を完了扱いしない。

## 共通方針

- PSの既存構文・既存プロジェクト・既存ゲームスクリプトを壊さない。言語仕様の変更は互換性テストと移行方針を先に用意する。
- A〜Cを別々の島にしない。PSの診断情報をエディターへ渡し、2D制作APIをPSから自然に扱えるようにする。
- 先に契約・診断・テストを整え、その後に機能を追加する。
- C++生成物、ブラウザー実行、ECS、2D表示で同じPSコードの意味が食い違わないことを受け入れ条件にする。

# A. PS言語・コンパイラ

## 現状確認

確認した実装:
- `app.py` にLexer、ExpressionParser、Parser、`validate_ast`、C++17 Generator、PS Interpreterが集約されている。
- 現在の基本構文は、変数代入、数値・文字列・論理値、配列、関数、if/elif/else、while/for、break/continue/return、算術・比較・論理・ビット演算、ECSのComponent/System宣言。
- ゲーム用PSは別の許可関数セットを使い、通常PSのC++コンパイル経路とは検証範囲を分けている。
- 通常PSの生成先はC++17。配列は主に`std::vector`、未初期化を含むローカル変数は`std::optional`、ユーザー関数はテンプレートを利用する。
- 公開環境の`/run`はOSレベルの隔離がないため停止されている。`/compile`はC++17ソースを返す。公開サーバーで生成コードを実行できると誤認させない。
- 既存のPythonテストにはパーサー上限、インタープリター予算、スコープ、実際のC++17コンパイル・実行テストがある。

## 確認できた課題

1. ASTに行番号はあるが、従来の生成C++にPSソース位置を伝える標準的な`#line`マッピングがなかった。外部C++コンパイラの診断が生成ファイルの行番号に寄り、PSの元の行へ戻りにくい。
2. Lexer / Parser / Semantic Validation / Interpreter / C++ Generatorが単一の`app.py`に密集しており、仕様変更時の責務分離とテスト範囲が分かりにくい。
3. 変数型の推論はリテラル・配列・一部の演算・組み込み関数を中心とした限定的な推論であり、関数の戻り値、複合式、空配列、混合数値型などの型契約を体系化する必要がある。
4. 現在のC++生成器はローカル変数を事前収集して`std::optional<T>`のスロットとして宣言する。未初期化読み取りを検出する安全性はあるが、必ず初期化される変数にもOptionalのコストが残る。Definite Assignment解析により、必要な変数だけOptionalにする最適化余地がある。
5. `range()`は現在`std::vector<int>`を生成するため、単純なforループでも一時配列を作る。C++バックエンドでは範囲ループをカウントループへ直接Loweringし、割り当てとメモリ帯域を節約できる。
6. 生成コードのグローバルな`using namespace std;`は名前空間を汚染するため、生成物の品質を高める段階で標準ライブラリ名を`std::`付きで明示する必要がある。
7. 関数パラメーターはC++テンプレート化される一方、PS側に明示的な型注釈、戻り値型、構造体/列挙型、モジュール境界の仕様がまだ揃っていない。
8. 現在の文法は汎用プログラミングの核を持つが、標準ライブラリ、モジュール/パッケージ、エラー処理、デバッグ情報、ドキュメント化された標準APIを成熟させる余地が大きい。
9. InterpreterとC++生成器の意味的一致を継続的に保証する必要がある。特に数値変換、整数除算、配列境界、文字列エスケープ、関数スコープ、ループ制御を差分テスト対象にする。
10. 今回追加した#lineはファイル名と行番号の対応であり、列番号・式単位の診断、PS側の構文/意味診断統一までは提供しない。これらを実現済みとして扱わない。

## 今回の実装

- C++生成時に、各PSステートメントと関数定義へ標準プリプロセッサ指令`#line N "filename.ps"`を出力するようにした。Compile APIは編集中のPSファイル名を受け取り、ファイル名部分を安全な文字集合へ正規化する。
- これにより、C++コンパイラが生成コード上のエラーを報告する場合でも、PSの元のファイル名・行番号を保持できる。実行時の式や制御フローは変更しない。
- `tests/test_compiler_scope.py`に、トップレベル・関数本体のソース行マッピングとC++17コンパイルを検証する回帰テストを追加した。
- これはA全体の完成を意味しない。現時点の小さな基盤改善である。

## PSをC++17の強みにつなげる設計

PSを「C++に変換できるだけの簡易言語」に留めない。PSは読みやすい高水準言語として保ち、C++17を性能・ネイティブ配布・既存資産接続のバックエンドとして使う。

### 言語側の方向性
- 明示的型注釈を任意機能として追加し、型推論と共存させる。最初は`int`、`float`、`bool`、`string`、配列、ユーザー定義構造体に限定する。
- `struct`、`enum`、名前空間/モジュール、標準ライブラリの仕様を段階的に定義する。
- 値の所有権・参照・可変性のルールを先に設計し、C++ポインターや参照をPSへ無制限に露出させない。
- 汎用関数は型制約とエラー診断を備えたジェネリクスへ発展させる。C++テンプレートのエラー文をそのまま利用者へ見せない。
- PSの標準APIを安定化し、文字列、コレクション、数学、ファイル/アセット、時間、ゲームエンジンAPIをモジュールとして整理する。

### C++バックエンドの方向性
- C++17標準ライブラリを適切に利用する。値の所有には`std::string`、`std::vector`、`std::optional`、型の選択には必要に応じて`std::variant`、アルゴリズムには`<algorithm>`を使う。
- C++テンプレートをPSのジェネリクス実装に利用し、コンパイル時最適化を活かす。
- Definite Assignment解析で必ず初期化されるローカル変数を通常のC++値として生成し、未初期化の可能性が残る変数だけOptionalで保護する。
- `range()`を毎回Vectorへ実体化せず、forループをC++のカウントループへ直接Loweringできる形にする。
- RAIIを前提に、ネイティブリソースの確保/解放をスコープで管理する。PS側に手動解放を乱立させない。
- ネイティブライブラリ連携は、任意のC++文字列を埋め込む方式ではなく、明示的なNative Module Manifestと型付きバインディングを介する。許可ヘッダー、公開関数、ABI、所有権、例外境界を検証する。
- 生成コードをCMakeプロジェクトとして出力し、Windows/macOS/LinuxのC++17ビルド検証をCIに追加する。Webランタイムとはバックエンド境界を明確にする。
- C++のコンパイル時間、バイナリサイズ、最適化レベル、デバッグビルド/リリースビルドを測定可能にする。

## Aの実装順序

1. **診断基盤**: #line、PS行・列を持つ診断型、構文/意味/生成エラーの統一。
2. **意味の一致**: InterpreterとC++生成結果の差分テスト、境界値テスト。
3. **型システム**: 型推論の仕様化、任意型注釈、戻り値型、配列型の整合性。
4. **標準ライブラリ**: 小さく安定した標準APIとAPIリファレンス。
5. **モジュール**: ファイル分割、依存関係、循環参照検出、ビルド単位。
6. **C++連携**: 型付きNative Module、CMake出力、クロスプラットフォームCI。
7. **IDE連携**: 診断、定義ジャンプ、補完、フォーマットを同じ言語サービスから提供。

## Aの受け入れ条件

- 既存のPSサンプルが意味を変えずに解析・生成される。
- Python側の意味検証とC++17の実コンパイル結果が一致する。
- 診断にPSファイル名・行・列・エラー分類が含まれる。
- C++予約語、識別子、文字列、数値、配列、関数、スコープの境界テストがある。
- Native Moduleは明示的な許可リストと型契約の外へ出られない。
- 仕様・サンプル・標準ライブラリのドキュメントが同じバージョンを指す。

# B. エディター・開発体験

## 現状確認

- IDEは`templates/index.html`中心の単一ページ構成で、コード入力はtextarea、行番号表示、Tabインデント、簡易自動インデント、カーソル位置、フォントサイズ、折り返し、ローカル下書き保存を持つ。
- Compileは`/compile`を呼び、生成C++を出力パネルへ表示する。Runは公開環境で実行できないため、ゲームスクリプトはブラウザーランタイム側の経路を使う。
- プロジェクトツリー、複数ファイル、アセット、シーン、Inspector、Game Viewが同じIDEに存在する。
- ECS InspectorにはComponent定義とScene Objectの編集連携がある。

## 確認できた課題

1. textareaベースのため、構文ハイライト、トークン単位の補完、ホバー情報、定義ジャンプ、参照検索、リネーム、折り畳みが不足している。
2. 構文/意味エラーを行・列へ紐付ける診断モデルと、エディター上のエラー一覧/該当行ジャンプが不足している。
3. PS標準API、ゲームAPI、ECS Component/Field、ユーザー定義関数の補完候補が一元管理されていない。
4. ファイルの保存状態、診断状態、コンパイル状態、実行/プレビュー状態の表示を統一する余地がある。
5. 大きなプロジェクトでの検索、ファイル間参照、リネーム、復旧、差分確認の体験がまだ限定的。

## 改善方法

1. まずPS言語サービスを独立した契約として定義する。入力はファイル群と編集中バッファ、出力は診断・シンボル・補完候補・定義位置。
2. エディターを一度に全面交換しない。既存のtextareaを保ったまま、診断パネルと行ジャンプを追加できるアダプター層を作る。
3. その後、ローカル同梱の成熟したエディター基盤へ段階移行する。外部CDN必須にせず、オフライン/低帯域でも起動できる構成にする。
4. PSの構文定義はLexer/Parserの仕様を唯一の基準にし、エディター側で別の独自パーサーを増やさない。
5. 補完候補はPS標準API、ゲームAPI、ECSスキーマ、プロジェクト内シンボルから生成する。
6. 複数ファイルのシンボル索引、定義ジャンプ、参照検索、リネームは診断基盤と型情報が安定してから追加する。

## Bの受け入れ条件

- 入力中の構文/意味診断がPSファイル・行・列と対応する。
- エラー項目を選択すると対象行へ移動する。
- PS組み込みAPI、ゲームAPI、ECS Component/Field、ユーザー関数の補完が正確である。
- 保存/復旧、複数ファイル、モバイル画面幅で既存機能を失わない。
- 外部CDN停止時にもエディターが起動する。
- 大規模ファイルで入力遅延と診断処理時間を計測する。

# C. 2Dエンジン

## 現状確認

- 2D/3D/AutoのView Modeがある。2D側はCanvas描画経路を持つ。
- PSゲームAPIに`draw_rect`、`draw_circle`、`draw_sprite`がある。SpriteはAssetStoreの画像アセットを参照する。
- `SpriteRenderer`は有効状態、画像参照、幅/高さ、色、形状、Layer、Sort Orderを保持するPersistent ECS Component。
- 今回、Scene Sprite描画へLayer/Sort Orderを適用し、Inspectorで両方を編集できるようにした。エディターの2Dプレビューと実行時Canvas描画のScene Sprite順序も揃えた。ただし、PSの一時的な`draw_rect`/`draw_circle`/`draw_sprite`コマンドはScene Sprite描画の後に別パスで描かれるため、全2D描画要素を一つのソート可能なRender Queueへ統合する作業は残る。
- `Collider2D`はPersistent ECS Componentとして衝突有効状態を保持する。
- 現在の衝突判定は矩形-矩形、円-円、円-矩形を中心とした重なり判定であり、衝突EnterイベントをPS callbackへ渡す。ペア探索はアクティブなColliderを二重ループで比較する方式で、Broad Phaseの空間分割はまだない。
- ECS移行によりSprite/Colliderの設定保存は進んでいるが、これは2Dエンジン全体の完成を意味しない。
- 3Dカメラ経路に対して汎用2D World Partition/Streamingはまだない。

## 確認できた不足

1. Tilemap/Tile Palette/Tile Brush、オートタイル、タイル単位の衝突生成。
2. Sprite Atlas、スプライトインポート設定、ピボット、Pixels Per Unit、フィルタリング、圧縮。
3. Sprite Animation Editor、フレームイベント、Animation State Machine、2D Skeletal/Bone Animation。
4. 2D専用Camera、Orthographic projection、Camera bounds、追従/デッドゾーン、複数カメラ。
5. 2D Physicsの体系化。Rigidbody2D、Box/Circle/Capsule/Polygon Collider、Trigger、Joint、Continuous Collision、Physics Debugger。
6. Sorting Layer/Orderの描画順保証、Y-sort、透明ソート、Sprite batching。
7. 2D Lighting、Shadow、Normal Map、Light Occlusion、画面空間エフェクト。
8. Pixel Perfect、整数スケーリング、仮想解像度、アスペクト比維持。
9. 2D Navigation、Grid/A*、動的障害物。
10. 2D World Partition、カメラ領域ベースのチャンク読込/解放、巨大Tilemapのメモリ管理。
11. 2D UIとゲームワールドの座標変換、タッチ/ゲームパッド入力の統一。
12. 2D専用のProfiler、Collision Debugger、Draw Call/Batch/Overdraw計測。

## 改善方法

### C1. 2Dの基礎契約
- World Units、Pixels Per Unit、原点、Y軸方向、画面座標/ワールド座標変換、カメラ投影を仕様化する。
- 既存SpriteRendererを互換レイヤーとして維持し、Pivot、flip、rotation、tint、material、sorting layer/orderを段階的に追加する。
- 2D専用の描画コマンドとバッチング境界を定義する。

### C2. Tilemapとアセット
- TileSet/TileMap/TileLayerをデータモデルとして定義し、Tile Palette/BrushはEditorツールとして実装する。
- TileMapの編集データと実行時チャンクを分離する。大規模マップは可視チャンクだけを描画/衝突生成する。
- アセットは既存AssetStoreを利用し、Atlas参照とimport metadataを追加する。

### C3. 2D Physics
- 現在のoverlap判定を互換維持しながら、Collider2Dの形状・Trigger・Layer Mask・Materialを明示化する。
- 固定時間刻み、Broad Phase、Narrow Phase、衝突イベント順序を定義する。
- 物理ソルバーは描画/Editorから分離し、決定性と性能をテストする。

### C4. アニメーション・ライティング
- Sprite Animationはフレーム列と時間で開始し、状態遷移とイベントを追加する。
- 2D LightingはSprite Normal MapとLight/Shadowを段階的に導入し、通常Spriteの既定画質・性能を壊さない。
- 2Dと3Dで共有できるAnimation/Asset/Resource/Profilerの仕組みは共有し、投影や描画順など2D固有の責務は分離する。

## Cの受け入れ条件

- 既存SpriteRenderer/Collider2Dを含むプロジェクトが移行なしで読み込める。
- TileMapの保存/再読込、Undo/Redo、チャンク境界、巨大マップの負荷試験がある。
- 2D Physicsは形状ごとの衝突、Trigger、Layer Mask、固定刻み、イベント順序をテストする。
- Sprite sorting、pivot、flip、camera transform、pixel-perfectの画像回帰テストがある。
- 低メモリ端末でチャンク解放、アセット参照、GPU/Canvasリソースの解放を確認する。
- 2D/3Dの機能が互いの品質や既存APIを不用意に破壊しない。

# 最初の作業優先順位

1. AのPS診断・ソースマップ・Interpreter/C++意味一致を強化する。
2. BでAの診断情報を受け取り、エラー一覧と行ジャンプを先に実装する。
3. CでSpriteRenderer/Collider2Dの互換契約と2D座標/カメラ契約を固める。
4. その後、Tilemapと2D Physicsを独立した縦切り機能として実装する。
5. 各縦切りはテスト・回帰・ドキュメントを通してからmainへ統合する。

この監査文書は実装済み機能の宣伝ではなく、A〜Cを完成させるための作業基準である。


## Follow-up implementation status (2026-12-05)

The foundation branch now includes: PS UTF-16 token spans and structured live diagnostics; contextual typed `let` declarations with type checks and C++17/interpreter lowering; a trusted language registry with PS as primary and Python as a secondary build-tool language; Python project files and version-specific CPython `.pyc` artifacts; unified 2D render ordering; Camera2D, sparse chunked TileMap2D, SpriteAnimation2D, 2D point lighting, and spatial-hash 2D collision broadphase. These are implementation slices with dedicated tests, not a claim that all commercial-editor features (for example full visual TileMap painting, full LSP completion/refactoring, or shadow-occluded 2D lighting) are finished.


Additional C implementation: visual TileMap cell painting and image mapping are now integrated into the project explorer; bounded deterministic A* navigation is exposed through the PS 2D API. The remaining C boundary is not basic TileMap authoring or pathfinding anymore, but advanced atlas workflows, collision response/solver breadth, lighting occlusion/shadows, navigation authoring tools, and profiling/integration depth.

The 2D physics narrowphase now also supports capsule and strictly convex polygon bodies through PS constructors. Polygon input is validated (3–32 local vertices; degenerate, duplicate-adjacent, collinear and concave boundaries are rejected) and participates in the same deterministic SAT collision path, mutual category/mask filters, sensor events and fixed-step impulse response. Capsule ends use a bounded 8-segment-per-semicircle convex approximation. This closes the missing shape-family API slice; it does not claim continuous collision detection, joints, arbitrary concave decomposition, shadow occlusion, or complete physics profiling.
