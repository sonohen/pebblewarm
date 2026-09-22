# Swarm Checkinアプリ「Pebblewarm」

## できること

### ユーザー

- Pebbleのコンパニオンアプリで、自分が開発者ポータルから取得した `client_id` と、`client_secret` を設定する。
  - 資格情報（`client_id` 、`client_secret`）が送信されたら、Local Storageに `access_token` が存在する場合にはLocal Storageから `access_token` を削除した上で、再度、`access_token` を取得する。
  - 資格情報を送信した後、もう一度設定画面を開くことでOAuth認証を開始する。
  - OAuth認証を完了せずに設定画面を再度開いた場合は、入力済みの資格情報を破棄して設定画面を表示する。
- 表示された、現在地点から近い場所（最大10件）のうち1カ所を選び、SELECTボタンを長押しすることで、非公開（Private）でチェックインできる。
  - チェックインする際に、確認は求められない。
- 前日又は当日にチェックインした時刻と場所の名称を、チェックインと同時にTimelineで確認できる。
- 下ボタンを長押しすることで、場所リストのキャッシュを強制的に更新できる。

### アプリ

- ユーザが設定した `client_id` と `client_secret` を元に、`code` と `OAuth Token` を取得する。`OAuth Token` は、Local Storageに保存する。
  - `client_id` と `client_secret` は、Local Storageに保存しない。
- アプリケーションの設定(`client_id`, `client_secret`)画面は、Pebble Clayによって実装する。
- action_barにより、リスト内の操作（上、下、チェックイン）を視覚的に示す。
- 場所のリストは、アプリケーションの起動時、再起動時に更新する。ただし、有効なキャッシュが存在する場合にはキャッシュを利用する。
- 場所の名前は、1行ではなく2行で表示する。
- SELECTボタンを長押しでチェックインに成功した場所は、場所の名称の前に「チェック」マークを表示することでチェックインの成否を確認することができる。チェックマークは、5秒後に削除する。
- 各リスト行内で、場所の名称を垂直方向の中央に配置する。
- エラー（シーケンス図に明記されない通信断、AppMessage送信失敗なども含む）に関するメッセージは、スタックされたウィンドウに表示する。
- 場所リスト（venue_id、場所名）は、Local Storageにキャッシュする。
  - 現在時刻とキャッシュの作成日時との差が5分以内の場合は、キャッシュした場所リストを使用する。
  - 場所リストと作成日時は、Local Storageの単一の固定キーに保存し、取得に成功するたびに上書きする。
- 使用する位置情報は、最大で5分前のものまでとする。

## できないこと

- 開発者の `client_id` と `client_secret` を使用した `OAuth Token` の取得
- 前日より前のチェックイン履歴の時刻と場所の確認
- 全てのチェックイン履歴の編集、削除
- 公開チェックイン
- 日本語化
- スマートフォンと接続されていないPebbleでのチェックイン

# 開発言語

- Pebble：C言語
- コンパニオンアプリ：JavaScript

# 内部仕様

## アプリケーションの設定、および OAuth Token の取得

```mermaid
sequenceDiagram
	autonumber
	actor User
	participant companion as pkjs
	participant localStorage as Local Storage
	participant webview as WebView
	participant fsapi as Foursquare API Server

	User ->> companion: 設定画面を開く

	companion ->> localStorage: access_tokenが保存されているかを確認
	alt access_tokenが保存されている場合
		companion ->> User: 削除するか確認
		User ->> companion: 回答
		alt 削除する
			companion ->> localStorage: access_tokenを削除
		else 削除しない
			companion -->> User: 設定画面を閉じる
		end
	end

	opt OAuth認証が必要な場合
		User ->> companion: 入力 (client_id, client_secret) & 送信
		Note right of companion: client_id, client_secretはメモリ上に一時保存する
		companion -->> User: 設定画面を閉じる
		User ->> companion: 設定画面をもう一度開く
		companion ->> webview: Pebble.openURL('/oauth2/authenticate(client_id)')
		webview ->> fsapi: GET /oauth2/authenticate(client_id)
		fsapi -->> webview: 認可画面
		webview -->> User: 認可画面を表示
		alt ユーザが認可しない場合
			User ->> webview: アクセスを許可しない
			webview ->> webview: 閉じる
			webview ->> companion: webviewclosed()
			companion ->> companion: 設定画面を表示する
		else ユーザがwebviewを閉じた場合
			User ->> webview: 閉じる
			webview ->> companion: webviewclosed()
			companion ->> companion: 設定処理を終了する
		else ユーザが認可する場合
			User ->> webview: アクセスを許可
			webview ->> fsapi: 認可を送信
			fsapi -->> webview: codeを含むHTTPSリダイレクトURL<br/>(https://sonohen.net/pebblewarm/callback/?code=***)
			webview ->> webview: codeをpebblejs://close#...のフラグメントへ変換
			webview -->> companion: webviewclosed(response)
			alt responseからcodeの取得に失敗した場合
				companion ->> companion: responseからcodeの取得に失敗した旨を表示する
				companion ->> companion: 設定画面を表示する
			else responseからcodeの取得に成功した場合
				companion ->> fsapi: GET /oauth2/access_token(client_id, client_secret, code, ...)
				fsapi -->> companion: HTTPレスポンス
				alt アクセストークンの取得に失敗した場合
					companion ->> companion: アクセストークンの取得に失敗した旨を表示する
					companion ->> companion: 設定画面を表示する
				else アクセストークンの取得に成功した場合
					companion ->> localStorage: アクセストークンを保存
					alt 場所リストのキャッシュが存在する場合
						companion ->> localStorage: 場所リストのキャッシュを削除
					end
					companion ->> companion: 一時保存したclient_id, client_secret, アクセストークンを破棄
				end
			end
		end
	end
```

## アプリケーションの起動と初期表示

```mermaid
sequenceDiagram
	autonumber
	actor User
	participant pebble as embeddedc
	participant companion as pkjs
	participant localStorage as Local Storage
	participant locationService as Location Service
	participant fsapi as Foursquare API Server

	User ->> pebble: アプリケーションを起動

	companion ->> pebble: コンパニオンアプリの起動完了
	pebble ->> companion: 初期化処理を依頼
	pebble ->> pebble: 場所を検索中である旨を表示

	companion ->> localStorage: アクセストークンの取得
	Note right of companion: アクセストークンは必要な処理を実行しているときにのみ、メモリ上に保持する。

	alt アクセストークンが取得できない
		companion -->> pebble: アクセストークン取得エラー
		pebble ->> pebble: コンパニオンアプリで初期設定するよう表示
	else アクセストークンが取得できた
		localStorage -->> companion: アクセストークン

		companion ->> localStorage: 場所リストのキャッシュの存在確認
		alt 場所リストのキャッシュが存在し、かつキャッシュの保存時刻が5分以内の場合
			companion -->> pebble: 場所リストの送信開始
			loop 最大10件
				companion -->> pebble: 場所(venue_id, 名前など)
			end
			companion -->> pebble: 場所リストの送信完了
			pebble ->> pebble: 場所を表示
			Note right of pebble: 表示順はFoursquare APIの返却順による
		else それ以外の場合
			companion ->> locationService: 現在地の取得を依頼 [許可が必要, 最大で5分前までの位置情報を使用]

			alt 位置情報が10秒以内に取得できない
				locationService -->> companion: 位置情報取得エラー
				Note right of companion: エラーは、位置情報の権限拒否、タイムアウト、その他の測位エラーにわけて表示する
				companion -->> pebble: 位置情報取得エラー
				pebble ->> pebble: 位置情報が取得できなかった旨を表示
			else 位置情報が取得できた
				locationService -->> companion: 位置情報(緯度、経度)
				companion ->> fsapi: GET /v2/venues/search (ll, limit=10, ...)
				Note right of companion: Authorizationヘッダーにaccess_tokenを設定
				fsapi -->> companion: HTTPレスポンス（ステータスコード、場所リスト他）
				companion ->> companion: 一時保存したアクセストークンを破棄
				alt 取得に成功
					companion ->> localStorage: 場所リストのキャッシュを作成（場所リスト、作成日時）
					alt 場所リストが0件の場合
						companion -->> pebble: 場所取得結果が0件警告
						pebble -->> pebble: 場所リストが0件である旨を表示
					else 場所リストが1件以上の場合
						companion -->> pebble: 場所リストの送信開始
						loop 最大10件
							companion -->> pebble: 場所(venue_id, 名前など)
						end
						companion -->> pebble: 場所リストの送信完了
						pebble ->> pebble: 場所を表示
						Note right of pebble: 表示順はFoursquare APIの返却順による
					end
				else 失敗
					companion ->> companion: HTTPステータスコードに基づいてエラーメッセージを生成する
					alt HTTPステータスコードが401の場合
						companion -->> pebble: アクセストークンエラー
						companion ->> localStorage: 無効なアクセストークンを削除
						companion ->> localStorage: 場所リストのキャッシュを削除
						pebble ->> pebble: コンパニオンアプリで再設定するよう表示
					else HTTPステータスコードが401以外の場合
						companion -->> pebble: 場所取得エラー
						pebble ->> pebble: エラー内容を表示
						Note right of pebble: エラー内容はpkjs側で判定し、pebbleに送信する
					end
				end
			end
		end
	end
```

## 下ボタン長押しによる場所リストの強制更新

```mermaid
sequenceDiagram
	autonumber
	actor User
	participant pebble as embeddedc
	participant companion as pkjs
	participant localStorage as Local Storage
	participant locationService as Location Service
	participant fsapi as Foursquare API Server

	User ->> pebble: 下ボタンを長押し

	pebble ->> companion: 場所リストの強制更新を依頼
	pebble ->> pebble: 場所を検索中である旨を表示

	companion ->> localStorage: アクセストークンの取得
	Note right of companion: アクセストークンは必要な処理を実行しているときにのみ、メモリ上に保持する。

	alt アクセストークンが取得できない
		companion -->> pebble: アクセストークン取得エラー
		pebble ->> pebble: コンパニオンアプリで初期設定するよう表示
	else アクセストークンが取得できた
		localStorage -->> companion: アクセストークン

		companion ->> locationService: 現在地の取得を依頼 [許可が必要, 最大で5分前までの位置情報を使用]

		alt 位置情報が10秒以内に取得できない
			locationService -->> companion: 位置情報取得エラー
			Note right of companion: エラーは、位置情報の権限拒否、タイムアウト、その他の測位エラーにわけて表示する
			companion -->> pebble: 位置情報取得エラー
			pebble ->> pebble: 位置情報が取得できなかった旨を表示
		else 位置情報が取得できた
			locationService -->> companion: 位置情報(緯度、経度)
			companion ->> fsapi: GET /v2/venues/search (ll, limit=10, ...)
			Note right of companion: Authorizationヘッダーにaccess_tokenを設定
			fsapi -->> companion: HTTPレスポンス（ステータスコード、場所リスト他）
			companion ->> companion: 一時保存したアクセストークンを破棄
			alt 取得に成功
				companion ->> localStorage: 場所リストのキャッシュを作成（場所リスト、作成日時）
				alt 場所リストが0件の場合
					companion -->> pebble: 場所取得結果が0件警告
					pebble -->> pebble: 場所リストが0件である旨を表示
				else 場所リストが1件以上の場合
					companion -->> pebble: 場所リストの送信開始
					loop 最大10件
						companion -->> pebble: 場所(venue_id, 名前など)
					end
					companion -->> pebble: 場所リストの送信完了
					pebble ->> pebble: 場所を表示
					Note right of pebble: 表示順はFoursquare APIの返却順による
				end
			else 失敗
				companion ->> companion: HTTPステータスコードに基づいてエラーメッセージを生成する
				alt HTTPステータスコードが401の場合
					companion -->> pebble: アクセストークンエラー
					companion ->> localStorage: 無効なアクセストークンを削除
					companion ->> localStorage: 場所リストのキャッシュを削除
					pebble ->> pebble: コンパニオンアプリで再設定するよう表示
				else HTTPステータスコードが401以外の場合
					companion -->> pebble: 場所取得エラー
					pebble ->> pebble: エラー内容を表示
					Note right of pebble: エラー内容はpkjs側で判定し、pebbleに送信する
				end
			end
		end
	end
```

## 場所の選択

```mermaid
sequenceDiagram
	autonumber
	actor User
	participant pebble as embeddedc

    User ->> pebble: 上、下ボタンを使って場所を選択
```

## チェックイン

```mermaid
sequenceDiagram
	autonumber
	actor User
	participant pebble as embeddedc
	participant companion as pkjs
	participant localStorage as Local Storage
	participant fsapi as Foursquare API Server

    User ->> pebble: 選択ボタンを長押しする
    pebble ->> companion: venue_idと共にチェックイン処理を依頼
	companion ->> localStorage: アクセストークンの取得
	Note right of companion: アクセストークンは必要な処理を実行しているときにのみ、メモリ上に保持する。

	alt アクセストークンが取得できない
		companion -->> pebble: アクセストークン取得エラー
		pebble ->> pebble: コンパニオンアプリで初期設定するよう表示
	else アクセストークンが取得できた
		localStorage -->> companion: アクセストークン
		companion ->> fsapi: POST /v2/checkins/add (access_token, venue_id, broadcast=private, ...)
		fsapi -->> companion: HTTPレスポンス（ステータスコード他）
		companion ->> companion: 一時保存したアクセストークンを破棄
		alt チェックインに成功した
			companion ->> companion: (Pebble.insertTimelinePinが使える場合) Pebble.insertTimelinePin()を実行
			companion -->> pebble: チェックイン結果の通知
			pebble ->> pebble: 場所の名前の左横にチェックマークを表示する
			pebble ->> pebble: 5秒経過後に、チェックマークを削除する
		else チェックインに失敗した
			companion ->> companion: HTTPステータスコードに基づいてエラーメッセージを生成する
			Note right of companion: エラー内容はpkjs側で判定し、pebbleに送信する
			alt HTTPステータスコードが401の場合
				companion -->> pebble: アクセストークンエラー
				companion ->> localStorage: 無効なアクセストークンを削除
				companion ->> localStorage: 場所リストのキャッシュを削除
				pebble ->> pebble: コンパニオンアプリで再設定するよう表示
			else HTTPステータスコードが401以外の場合
				companion -->> pebble: チェックインエラー
				pebble ->> pebble: エラー内容を表示
			end
		end
	end

```

## アプリケーションの終了（明示・非明示的含む）

```mermaid
sequenceDiagram
	autonumber
	participant pebble as embeddedc

	pebble ->> pebble: メモリを解放する
	pebble ->> pebble: アプリケーションを終了する
```
