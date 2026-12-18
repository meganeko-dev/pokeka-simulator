# CPU機械学習 学習プロセス・ロジック情報収集

作成日: 2026-12-19  
対象: Pokémon TCG AI Battle Challenge 上位解法と基礎論文  
前提: Basic Box対ドラパルトex専門から開始、小型Transformer、現行ルールCPUを教師・相手・フォールバックとし、WP-1で判断APIと速度計測を進めている。

## 結論

上位解法と基礎資料から、私たちに最も合う学習プロセスは次の形である。

1. 合法候補だけをトークン化し、pointer型headで採点する。
2. ルールCPUの両側判断で行動クローンし、安全な初期方策と価値モデルを作る。
3. 学習者自身が訪れた局面へルールCPUがラベルを付けるDAgger型追加学習で、分布ずれを減らす。
4. 終局報酬PPOへ移行し、教師KL／cross-entropy項は最初だけ残して減衰させる。
5. 相手は最新モデルだけでなく、ルールCPU、過去checkpoint、弱点重視サンプリングを含む小規模leagueにする。
6. checkpoint選別、confirmation、final holdoutを、seed・デッキ変種・相手policyの軸で分離する。
7. 特権critic、ベイズ推定、カードテキスト埋め込み、深い探索、相手別policy群は、初期学習が安定してから個別A/Bで追加する。

特に重要なのは、上位解法の巨大な学習量をそのまま目標にしないことである。借りるべき中心は、合法候補採点、決定的トラッカー、終局報酬PPO、凍結相手、段階的専門化、固定相手での評価規律である。

writeupの数値は各チームの自己申告であり、査読論文ではない。また「steps」は、自己回帰選択の各段階、environment step、transition、decisionなど定義がチームごとに異なるため、単純比較できない。

## 1. 上位解法から確認できる共通形

### 1.1 合法候補採点

上位解法は、固定の行動番号を出力していない。エンジンが提示する合法候補をトークン化し、各候補へ点数を付けて、合法集合内だけでsoftmaxする。

候補には、少なくとも次を結び付ける必要がある。

- 候補kind
- 発生源カード／個体
- 対象カード／個体
- ワザ、特性、効果、効果文脈
- コストとして選ぶカードやエネルギー
- 移動先
- 数値選択の値
- 重複数
- 選択済み状態と残り予算
- ダメージ、KO、不足エネルギー、サイドなど決定的結果特徴

複数選択は、1枚ずつの自己回帰選択とSTOPに分解する方式が多い。エネルギー付着や進化も「カードを選ぶ→対象を選ぶ」の2段階に分け、各選択後に観測を更新する。

STOP、任意効果の辞退、番終了、候補なし自動進行は、同じ「何もしない」に潰さず区別する。

### 1.2 観測トークン

初期モデルでは次の構成が妥当である。

- global token
- 自分／相手のカード種別summary token
- 自分／相手の場の個体token
- 自分の手札個体token
- スタジアムtoken
- effect token
- context token
- tracker／recent action token
- 合法候補token
- STOP token
- value／CLS token

山札、トラッシュ、既知サイドはカード種別ごとの枚数summaryへ圧縮し、場と手札は個体差が重要なので個体tokenを残す。flgは通常90〜150token、Michal1337は300token超を反省点として挙げている。小型モデルとブラウザ推論ではtoken数を抑える必要があるが、候補を黙って切り捨ててはいけない。

### 1.3 カード表現

カードID埋め込みだけに依存せず、構造化特徴を併用する。

- カード種別、進化段階、タイプ
- HP、弱点、抵抗、にげるコスト、サイド枚数
- 進化元／進化先関係
- ワザのコスト、基本ダメージ、対象、効果タグ
- 特性の誘発条件と効果タグ
- トレーナーズ種別と効果タグ
- エネルギーが供給するタイプ
- ex、ACE SPEC、テラスタル等の区分

KawattaTaidoは約73万パラメータでも、カードID、87次元効果タグ、状態を組み合わせて機能している。カードテキスト埋め込みは未知カード転移に有効な可能性があるが、Basic Box対ドラパルトex専門の初期段階では、シミュレータASTから作る構造化効果タグを優先する。

### 1.4 決定的トラッカー

記憶をRNNに任せるより、まず公開履歴から確定できる情報を外部トラッカーで保持する解法が多い。

保持すべき情報は次である。

- 自分の開始デッキに対する残り枚数
- 自分の山札に残っている確定枚数
- 自分のサイドに落ちている確定カード
- 自分の山札トップの既知情報
- 相手の公開カードによる下限枚数
- 相手手札のうち公開されたカード
- サーチ、ドロー、山札へ戻す、シャッフルした履歴
- 使用済み特性、サポート使用、手貼り、にげるの使用状況
- 直前のワザと対象
- スタジアム、ロック、継続効果と残り期間
- サーチで見た山札内容と、その後のシャッフル／移動による知識失効

トラッカーはエンジン側の決定的処理として実装し、同じ公開履歴からは常に同じ観測が得られることをテストする。

### 1.5 非公開情報の扱い

上位解法は大きく2派に分かれる。

- Lucaのように、履歴から確定した事実と上下限だけを入力する方式
- KawattaTaidoのように、相手アーキタイプと伏せ札の期待枚数をベイズ推定する方式

KawattaTaidoではベイズ推定入力が+4.9ポイント、95%区間［+2.7, +7.1］、n=2,000と報告されている。ただし私たちの初期専門対面では相手アーキタイプ推定の価値は限定的であり、まず事実・下限のみで情報境界を固め、期待枚数は別channelとして後からA/Bする方が安全である。

観測項目は概念上、次を区別する。

- 現在公開されている事実
- 過去に公開され、トラッカーが保持している事実
- 公開情報から決定的に導ける事実
- 下限／上限
- 確率推定
- 対面既知条件でのみ使える情報
- 特権情報

教師CPUが対面既知、山札順、サイド内容、内部自動判断の結果を使っている場合、その選択を教師ラベルにすると情報漏れになる。WP-1Bでは教師CPUも非公開情報監査の対象にする。

### 1.6 候補結果特徴と遷移特徴

palsystemは各合法候補を浅くシミュレーションし、ダメージ、回復、サイド、カード移動、盤面変化、新たに可能になる行動を遷移特徴として入力した。深さ3＋後続確認は深さ1より平均約2ポイント高かったと報告している。

LumenLiquidityでも、KOまでの不足、付着後の不足エネルギー、弱点・抵抗適用後ダメージなどの候補結果特徴が有効だった。

私たちのWP-2では、深い遷移探索から始めず、決定的に計算できる次から入れる。

- 与えるダメージとKO可否
- KOまでの不足
- 取れる／取られるサイド
- 回復量
- ドロー枚数、サーチ可否
- 付着後に不足するエネルギー
- 新たに使えるようになるワザ／特性
- 移動先と盤面変化
- 自分のポケモンがきぜつするコスト
- 効果が未知情報や乱数に依存するかどうか

遷移特徴を生成する場合は、未知情報が必要になった時点で止め、深さと打ち切り理由を記録する。

### 1.7 推論時探索

上位解法では、学習済み方策のgreedy選択が中心である。Luca、Unown Gradiant、LumenLiquidity、palsystemはいずれも探索／再順位付けで明確な利益を得ていない。KawattaTaidoでも採用されたのは強制勝ちmate searchだけで、価値head lookaheadと自番全体探索は不採用だった。

初期推論は次を推奨する。

1. モデルが合法候補を採点する。
2. 決定的に証明できるリーサル／mateがあれば優先する。
3. 支配行動マスクは、誤って正しい手を消さないことを検証してから入れる。
4. モデル失敗、候補不正、版不整合ではルールCPUへフォールバックする。

MCTS、ISMCTS、beam search、深いlookaheadは、純方策モデルが安定した後の後付けA/B候補である。

## 2. 学習プロセス

### 2.1 行動クローン

行動クローンは上位解法で必須ではない。Luca、palsystem、Unown Gradiant、KawattaTaidoは主に自己対戦RLで学習している。一方、flgはSlowkingの稀な準備手順を発見できず、約1,000 replayの行動クローニングで手順を示した。Michal1337とgoonewも模倣学習をwarm startに使っている。

私たちにはルールCPUという教師があるため、行動クローンは最終方策ではなく、PPO開始点と安全な初期挙動を作る用途が適切である。

教師データでは次を守る。

- Basic Box側とドラパルトex側の両方の判断を記録する。
- 勝った側だけを残さない。勝敗と判断の相関を学習し、負け局面での回復行動の分布が歪むためである。
- 試合単位でtrain／validationを分割し、同じ試合の判断を両方へ入れない。
- seed、デッキlist、方針versionも分割条件に含める。
- 強制判断、候補1つだけの判断、STOP、複数選択の各段階を区別する。
- top-1一致率だけでなく、判断種類別一致率、log loss、候補数別一致率、valueのBrier score／較正、先攻後攻別勝率を測る。

### 2.2 DAgger型追加学習

DAggerは、学習者自身にrolloutさせ、学習者が実際に訪れた局面について教師へ正解を問い合わせ、そのデータを集約して再学習する方法である。ポケカ上位解法で採用が明示された例は確認できていないため、一般論として有効だが未検証の部品である。

ただし私たちの教師はルールCPUであり、任意の局面で何度でも問い合わせできるため、条件は非常に合っている。

推奨手順は次である。

1. ルールCPU同士のデータで初期行動クローンを作る。
2. 学習者対ルールCPUでrolloutする。
3. 学習者が訪れた局面へルールCPUがラベルを付ける。
4. データを集約して再学習する。
5. 教師一致率ではなく、勝率、先攻後攻別勝率、非合法手率、推論遅延で評価する。

教師ラベルは学習者と同じ可視情報だけで決めなければならない。

### 2.3 PPO初期設定の候補

上位解法では、終局報酬だけで学習できた例が多い。palsystem、Unown Gradiant、flg、LumenLiquidity、Michal1337は基本的に勝ち+1、負け−1である。KawattaTaidoだけがサイド取得・喪失への±0.1を明示的に採用し、Unown Gradiantではサイド報酬整形が失敗している。

WP-3の開始点としては次が妥当である。これは移植ではなく探索範囲の初期値である。

- 報酬: 勝ち+1、引き分け0、負け−1
- γ: 1.0を第一候補、0.997を比較候補
- GAE λ: 0.925〜0.95
- PPO clip: 0.2
- entropy係数: 行動クローン初期化後は0.002〜0.005、探索不足が見えれば0.01まで上げる
- 学習率: 5e-5〜1e-4
- value係数: 0.5
- advantage正規化: minibatch単位
- rollout: 速度が許せば65k〜262k learning decisions／更新
- minibatch: 8k〜16k
- epoch: 大きなrolloutなら1 epoch。小さいrolloutで複数epochにする場合は近似KLによるearly stopを付ける
- 教師KL: 0と小さい値、例えば0.005以下をA/Bし、PPO進行に伴って減衰させる

palsystemは262,144 transitions／更新、Michal1337は196,608／更新で、どちらも1 epochだった。これは新鮮な自己対戦データを大量に集め、再利用を抑える設計である。ただし前提には高速な試合生成がある。WP-1の速度が不足する場合は、rollout量を無理に増やすより、更新頻度と実験回数を確保する。

PPOは実装詳細の影響が大きいため、台帳へ次を残す。

- advantage正規化
- value loss係数、value clipの有無
- entropy係数
- 学習率と減衰
- clip範囲
- epoch数、minibatchサイズ、rollout量
- 勾配clip
- 初期化
- 観測・候補特徴の正規化
- 教師KL項の係数と減衰方法
- 相手混合比
- 学習seed

### 2.4 Kickstarting／教師KL

Kickstartingは、行動クローン後にRLへ切り替えるのではなく、RL損失へ教師蒸留項を同時に入れ、その係数を徐々に下げる方法である。ポケカ上位でKickstartingそのものの採用は確認できていないが、teacher-KL蒸留に近い要素はある。

私たちの場合、初期はルールCPUの基本戦術を保ち、後半は勝率最大化へ移行できる。ただしルールCPUが決定論的なら教師分布はone-hotであり、第二候補・第三候補の情報は得られない。内部スコアをsoft label化する場合は、確率として較正されている保証がないためA/Bが必要である。

### 2.5 相手サンプリングとleague

相手を最新モデルだけにすると循環や忘却が起き、ルールCPUだけにすると決定論的な癖へ過適合する。上位解法では、凍結snapshot、弱点重視のPFSP、珍しいデッキの優遇、mirror比率の調整が繰り返し現れる。

Basic Box対ドラパルトex専門化の初期候補は次である。割合は論文の数値ではなく実験設計案である。

- 現行モデル自己対戦: 40〜50%
- 凍結snapshot: 20〜30%
- ルールCPUと優先順位変種: 20〜30%
- 弱い／ランダム合法手相手: 最大5%

両デッキを操縦させる場合は、Basic Box側とドラパルト側の学習量、先攻後攻、勝率を分けて監視する。片側だけが強くなると、もう片側の学習信号が痩せる。

PFSPは有効だが、重みに上限と下限を付ける。負けている相手だけに寄せると通常局面の分布が崩れ、勝てる相手への退行を見逃す。勝率EMAだけでなく対戦数に基づく不確実性も持たせる。

AlphaStar式exploiterは小規模に試す価値があるが、ポケカ上位での採用証拠は確認できていない。優先順位はleague＋PFSPの後である。

### 2.6 専門化とcoverage

専門化の効果は上位解法で大きい。Luca、palsystem、KawattaTaido、Michal1337はいずれも専門化で改善したと報告している。ただし相手policyやデッキpoolが固定されているため、未知の強い相手にも同じだけ改善するとは言えない。

coverageについてはflgが重要である。稀なカードを含むcoverage deckを訓練分布へ加えることで、未知相手への頑健性が改善した。

私たちは最初からBasic Box対ドラパルトex専門に絞るが、評価では次を分ける。

- 代表list同士の勝率
- ドラパルトex構築変種への勝率
- 未知policyへの勝率
- holdout exploiterへの勝率
- 先攻勝率、後攻勝率
- 最悪coverage層の勝率

coverage層として、先攻／後攻、マリガン、たね1枚スタート、初手サポート、2〜3ターン目の攻撃可否、最初に攻撃したポケモン、サイド差、ベンチ枚数、相手の進化段階、KO経路、残り山札、手札枚数、行動種別などを記録する。各層の標本数、勝率、信頼区間、全体に占める割合を出す。

### 2.7 checkpoint選別、EMA、重み平均

goonewでは、単一checkpoint 79.16%、追加学習79.43%、4 checkpoint ensemble 82.26%、直近64 checkpointの重み平均83.49%と報告されている。flgもEMAとchampion方式を使っている。

私たちでも次を候補にする。

- EMA
- checkpoint重み平均
- champion方式
- ensembleはブラウザ推論コストが増えるため、重み平均で同等ならそちらを優先する

ただし、多数のcheckpointを同じ評価seedで測り最大勝率を選ぶと上方バイアスが入る。screening、confirmation、final holdoutを分離し、候補総数、落選理由、選択規則を台帳へ残す。

## 3. 評価と過適合対策

### 3.1 標本数

勝率50%付近では、95%信頼区間の半幅は概ね次である。

| 対戦数 | 95%CI半幅 |
|---:|---:|
| 100 | ±9.8pt |
| 256 | ±6.1pt |
| 512 | ±4.3pt |
| 1,000 | ±3.1pt |
| 2,000 | ±2.2pt |
| 4,000 | ±1.55pt |
| 10,000 | ±0.98pt |

256戦や512戦は学習曲線の監視には使えても、1〜3ptのcheckpoint差の最終判定には弱い。screeningは相手条件あたり最低500試合程度、採用判断は既存方針どおり4,000試合級の対応seed比較を使う。

既存の4,000戦×2条件は、独立評価なら約3.1pt差を80%検出力で拾う設計である。1〜2pt差については「差なし」ではなく「未判定」になりやすいことを台帳へ明記する。paired seed比較で必要数を減らせる可能性はあるが、行動分岐後に乱数消費順序が変わるとpairing効果は弱くなるため、paired差の不一致率と実測分散を記録する。

途中で信頼区間を見て有意になったら止める方法は誤判定率を膨らませる。逐次検定を使うなら境界を実験前に台帳へ書く。

### 3.2 学習seedの分散

対戦数を増やしても学習seedの分散は消えない。

- このcheckpointは現行CPUより強い: 未使用seedで十分な対戦数
- この学習レシピが良い: 複数学習seedで再学習
- 小型化しても劣化しない: 複数学習seed＋同一評価protocol
- ドラパルトex一般に強い: 複数構築・複数相手policyのholdout

探索段階は1学習seedでもよいが結論は候補と明記し、レシピ採用判定では最低3学習seed、できれば5学習seedを使う。各runを単にpoolせず、runをclusterとしてbootstrapし、中央値、IQR、最悪runも併記する。

### 3.3 holdout設計

holdout軸は複数ある。

| 軸 | train／selection | final holdout |
|---|---|---|
| 対戦seed | 学習・checkpoint選択用seed帯 | 完全未使用seed帯 |
| 自分デッキ | 現行Basic Box list | 採用候補の近傍変種 |
| 相手デッキ | ドラパルトex代表list | 枚数違い、テック違い、別系統 |
| 相手policy | ルールCPU、league相手 | 未投入CPU版、holdout exploiter、別seed学習相手 |
| 先攻後攻 | 50:50固定 | 50:50固定しつつ層別報告 |
| 初期条件 | 通常分布 | 通常分布が主判定、事故局面はstress test |

final holdoutで負けたから調整して同じholdoutで再測定すると、そのholdoutはvalidationに格下げされる。新しいfinal holdoutが必要である。

### 3.4 台帳追加項目

既存台帳へ次を追加すると、選択バイアスと汎化を後から監査できる。

- 学習run ID、学習seed、初期化元checkpoint、教師policy版
- 訓練相手混合比、league snapshot ID、exploiter世代
- 自分デッキhash、相手デッキhash、構築変種ID
- 評価seed帯、pairedかどうか、乱数stream方式
- screening／confirmation／finalの区別
- 候補checkpoint総数、落選理由、選択規則
- 総対戦数、先攻後攻別標本数、勝率、信頼区間、paired不一致率
- 相手カテゴリ別勝率、最悪相手、holdout exploiter結果
- coverage層別標本数と勝率
- A/Aテスト、known-badテストの直近結果
- final holdoutを開けた回数

## 4. WP-1B／WP-2／WP-3への反映

### WP-1Bで必ず決めること

- 判断オブジェクトにdecisionId、actor、kind、source、effectContext、selectionConstraints、selectedSoFar、STOP可否、辞退可否、番終了かどうかを持たせる。
- 候補オブジェクトにcandidateId、kind、発生源、対象、効果、コスト、移動先、数値、重複数、選択済み状態、決定的結果特徴を持たせる。
- 盤面個体、手札カード、効果発生源へentity IDを持たせ、候補から参照できるようにする。
- 複数選択では既選択、対象ごとの選択回数、残り予算、中間配分、STOP可否を観測へ入れる。
- 候補順序とIDを山札順、手札内部順、サイド位置から決めない。
- 同等候補は初期APIでは統合せず、重複数を記録する。
- 情報の出所と知識条件を区別し、教師CPUの情報漏れを検証する。
- PPO記録に合法手マスク、選択時log probability、value予測、報酬、終局・打ち切り区分、acting player、model／teacher／forcedの別、安全層上書きを確保する。

### WP-2で取り込むこと

- memoryless小型Transformer、候補pointer採点、自己回帰＋STOP
- global／summary／個体／手札／effect／context／tracker／候補token
- カードID埋め込み＋構造化効果タグ
- 候補結果特徴
- ルールCPU両側判断による行動クローン
- DAgger型追加学習
- 候補wise MLPなど単純baseline
- EMA／checkpoint重み平均
- shadow modeと限定判断の再順位付け
- ブラウザ推論のp95遅延、候補数最大時遅延、fallback発生率

価値モデルは公開情報だけから勝敗を予測させ、サイド差baselineと比較する。Brier score、log loss、calibrationを未使用試合で測る。価値モデルは教師方策下の価値を推定しているため、代替手ランキングへ直接使う場合は別途A/Bする。

### WP-3で取り込むこと

- 行動クローン／DAgger初期化からPPOを開始する。
- 報酬はまず勝ち+1、引き分け0、負け−1にする。
- 教師KL項あり／なし、減衰速度違いをA/Bする。
- サイド報酬は初期設定に入れず、±0.05または±0.1を別実験にする。入れる場合は終局時に残りサイドを精算し、勝敗と矛盾させない。
- 相手は自己対戦、凍結snapshot、ルールCPU、弱点重視サンプリングを混ぜる。
- 無限ループ対策のdecision上限は必要だが、通常敗北と混ぜずtruncationとして記録する。
- 異常勝率、早期番終了、攻撃可能時の非攻撃、山札消費異常、同一状態反復、特定カードを使わなくなる崩壊を監視する。
- screening、confirmation、finalを分け、未使用seed、両先後、両デッキ操縦、失敗・打ち切り込み感度分析を行う。

## 5. 初期段階で取り込まないもの

- 数十億stepsを前提にした計画
- 特権criticの初期導入
- 勝者側だけの行動クローン
- 密な報酬整形の初期導入
- 大きなleagueや相手別policy群の初期導入
- 2-net交互専門化の初期導入
- MCTS、ISMCTS、beam search、深いlookaheadの初期導入
- カードテキスト埋め込みへの依存
- 手書きルールの広範なmask
- 256試合程度でのcheckpoint最終選別
- DouZero式Deep Monte-Carloを主学習法にすること

特権criticはpalsystem、Unown Gradiant、goonewが使っているが、非公開情報境界の検証が終わるまでは漏洩経路を増やす。まず公開情報criticで学習曲線を作る。

DouZeroから借りるべきなのは、合法行動を特徴付きで採点する設計思想であり、Deep Monte-Carloそのものではない。モンテカルロ推定は高分散で、シミュレータ速度が限られる私たちの環境ではPPO＋GAEの方がサンプル効率で有利と考えられる。

## 6. 未確認・注意点

- 上位解法のwriteupは自己申告であり、条件が揃った比較ではない。
- steps、samples、transitions、decisionsの定義が異なる。
- 専門化効果は固定相手条件での報告が多く、未知の強い相手への改善量は未確認である。
- DAgger、Kickstarting、AlphaStar式exploiter、DouZero式Deep Monte-Carloがポケカ上位で採用された証拠は確認できていない。
- ベイズ推定、特権critic、遷移特徴、カードテキスト埋め込みは有効例があるが、私たちの初期専門対面で同じ効果が出るかはA/Bが必要である。
- コンテスト公開コードやリプレイの再利用は、ライセンスと利用条件を確認するまで参考資料としてのみ扱う。

## 参考資料

### ポケカ上位解法

- Luca, “Aim to Be a Pokémon Master”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/new-writeup-1784257142000
- palsystem, “2nd Place in Simulation: From 3,341 Decks to One Specialist”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/new-writeup-1788449799640
- Unown Gradiant, “All Decks on Hand”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/team-unown-gradiant-solution-all-decks-on-hand
- flg, “A Simple Learning Loop for a Complex Card Game”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/new-writeup-1782463123738
- KawattaTaido, “Seek Inspiration, Not Imitation”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/new-writeup-1787373273295
- LumenLiquidity, “7th Place Solution for the PTCG AI Battle Challenge”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/7th-place-solution-for-the-ptcg-ai-battle-challeng
- goonew, “17th Place Solution: Broad Coverage, Focused Specialists, Complementary Decks”  
  https://www.kaggle.com/competitions/pokemon-tcg-ai-battle-challenge-strategy/writeups/new-writeup-1789312296888
- Michal1337, `pkmn-kaggle`  
  https://github.com/michal1337/pkmn-kaggle/blob/HEAD/README.md

### 基礎論文・評価

- Schulman et al., “Proximal Policy Optimization Algorithms”  
  https://arxiv.org/pdf/1707.06347
- Schulman et al., “Generalized Advantage Estimation”  
  https://arxiv.org/html/1506.02438
- Ross et al., “A Reduction of Imitation Learning and Structured Prediction to No-Regret Online Learning”  
  https://proceedings.mlr.press/v15/ross11a/ross11a.pdf
- Schmitt et al., “Kickstarting Deep Reinforcement Learning”  
  https://arxiv.org/pdf/1803.03835
- Vinyals et al., “Pointer Networks”  
  https://arxiv.org/abs/1506.03134
- Vinyals et al., “Grandmaster level in StarCraft II using multi-agent reinforcement learning”  
  https://doi.org/10.1038/s41586-019-1724-z
- Zha et al., “DouZero: Mastering DouDizhu with Self-Play Deep Reinforcement Learning”  
  https://proceedings.mlr.press/v139/zha21a.html
- Cowling et al., “Information Set Monte Carlo Tree Search”  
  https://doi.org/10.1109/TCIAIG.2012.2200894
- Engstrom et al., “Implementation Matters in Deep Policy Gradients”  
  https://arxiv.org/abs/2005.12729
- Henderson et al., “Deep Reinforcement Learning That Matters”  
  https://aaai.org/papers/11694-deep-reinforcement-learning-that-matters/
- Agarwal et al., “Deep Reinforcement Learning at the Edge of the Statistical Precipice”  
  https://proceedings.neurips.cc/paper/2021/hash/f514cec81cb148559cf475e7426eed5e-Abstract.html
- Cawley & Talbot, “On Over-fitting in Model Selection and Subsequent Selection Bias in Performance Evaluation”  
  https://www.jmlr.org/papers/volume11/cawley10a/cawley10a.pdf
