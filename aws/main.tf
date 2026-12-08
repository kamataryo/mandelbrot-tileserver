# 共有したリンクのカードの絵を描く Lambda（og.mjs）と、描いた絵を置く S3（issue #3）。Cloudflare の Worker からだけ呼ぶ。
# 公開: terraform -chdir=aws init -plugin-dir=providers && terraform -chdir=aws apply（state は手元の aws/terraform.tfstate）
# 関数 URL と鍵を Worker に渡す:
#   terraform -chdir=aws output -raw url | wrangler secret put OG_URL
#   terraform -chdir=aws output -raw key | wrangler secret put OG_KEY
#
# プロバイダーはレジストリから取らず、aws/providers（Git では追わない）に置いた手元の実物から入れる。
# 2026 年 12 月 5 日に HashiCorp のリリース用の鍵が漏れた恐れがあり、署名が正しくても新しい版や配布物を信じられないため。
# 置いたのは、ほかのプロジェクトが侵害より前に取ってきたもので、Apple のコード署名の時刻（Apple のサーバーが刻む）で、
# 侵害より前に HashiCorp が作ったものだと確かめた（codesign -dvv で Timestamp、codesign --verify --strict で改変なし）。
# 版を上げるのは、HashiCorp が鍵を替え終えたと言ってから
terraform {
  required_providers {
    aws     = { source = "hashicorp/aws", version = "6.69.1" }    # 署名 2026-10-16
    archive = { source = "hashicorp/archive", version = "2.8.1" } # 署名 2026-09-11
    random  = { source = "hashicorp/random", version = "3.9.0" }  # 署名 2026-05-13
  }
}

provider "aws" {
  region = "ap-northeast-1"
}

resource "aws_s3_bucket" "og" {
  bucket_prefix = "mandelbrot-og-" # 新しいバケットは、はじめから公開されない
}

# 好きな場所を描かせ続けられても増え続けないよう、描いてから 30 日で消す。消えた絵は、次に頼まれたときに描き直す
resource "aws_s3_bucket_lifecycle_configuration" "og" {
  bucket = aws_s3_bucket.og.id
  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = 30
    }
  }
}

# リポジトリと同じ並びで zip にする。og.mjs は ../card.mjs と ../docs を読む
data "archive_file" "og" {
  type        = "zip"
  output_path = "${path.module}/og.zip"
  dynamic "source" {
    for_each = toset(["aws/og.mjs", "card.mjs", "docs/kernel.js", "docs/palettes.js", "docs/tile.js"])
    content {
      filename = source.value
      content  = file("${path.module}/../${source.value}")
    }
  }
}

resource "aws_iam_role" "og" {
  name_prefix = "mandelbrot-og-"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy_attachment" "logs" {
  role       = aws_iam_role.og.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "s3" {
  role = aws_iam_role.og.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject"], Resource = "${aws_s3_bucket.og.arn}/*" },
      { Effect = "Allow", Action = "s3:ListBucket", Resource = aws_s3_bucket.og.arn }, # まだない絵を、AccessDenied でなく NoSuchKey で知る
    ]
  })
}

resource "random_password" "key" {
  length  = 40
  special = false
}

resource "aws_lambda_function" "og" {
  function_name    = "mandelbrot-og"
  role             = aws_iam_role.og.arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "aws/og.handler"
  filename         = data.archive_file.og.output_path
  source_code_hash = data.archive_file.og.output_base64sha256
  # メモリに比例して CPU も増え、10 GB で 6 vCPU。絵を 8 つの正方形に分けて、並べて描く。
  # 作ったばかりのアカウントは 3008 MB までのことがある。そのときは下げるか、Service Quotas で上限を上げる
  memory_size = 10240
  timeout     = 60 # クローラーが待てなくても描き終え、S3 に置いて次から出す
  # 誰でも好きな場所を描かせられるので、同時に描く数を抑える。描かせ続けられたときの費用は、ほぼこの数 × メモリで決まり、
  # 2 本がひと月ずっと埋まると、Lambda だけで約 700 ドル（東京、arm64）。
  # アカウントの同時実行数が 10 のままだと、予約できずに apply が失敗する（予約しない分を 10 残す決まり）
  reserved_concurrent_executions = 2
  environment {
    variables = { BUCKET = aws_s3_bucket.og.bucket, KEY = random_password.key.result }
  }
}

resource "aws_lambda_function_url" "og" {
  function_name      = aws_lambda_function.og.function_name
  authorization_type = "NONE" # 代わりに、og.mjs が x-og-key ヘッダーの鍵を確かめる
}

# 関数 URL で呼ぶには、InvokeFunctionUrl と InvokeFunction の両方の許可が要る（2025 年 10 月から）
resource "aws_lambda_permission" "url" {
  statement_id           = "FunctionURLAllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.og.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "invoke" {
  statement_id             = "FunctionURLAllowInvokeAction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.og.function_name
  principal                = "*"
  invoked_via_function_url = true
}

output "url" {
  value = aws_lambda_function_url.og.function_url
}

output "key" {
  value     = random_password.key.result
  sensitive = true
}
