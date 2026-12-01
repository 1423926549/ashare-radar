use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use reqwest::Client;

use crate::models::{AlertEvent, SmtpConfig, WebhookConfig};

pub async fn send_email_alert(smtp: &SmtpConfig, event: &AlertEvent) -> Result<()> {
    let subject = format!(
        "[A-Share Radar · {}] {} ({}) {}",
        event.severity.zh_label(),
        event.stock_name,
        event.symbol,
        event.title
    );
    let body = format!(
        "级别: {}\n标的: {} ({})\n触发时间: {}\n异动摘要: {}\n详情: {}\n",
        event.severity.zh_label(),
        event.stock_name,
        event.symbol,
        event.triggered_at,
        event.title,
        event.description
    );
    send_raw_email(smtp, &subject, &body).await
}

pub async fn send_test_email(smtp: &SmtpConfig) -> Result<()> {
    let subject = "[A-Share Radar] 邮件通知通道测试成功";
    let body = "这是一封来自 A-Share Radar 本地监控系统的测试邮件，说明您的 SMTP 通道配置正常。";
    send_raw_email(smtp, subject, body).await
}

pub async fn send_raw_email(smtp: &SmtpConfig, subject: &str, body: &str) -> Result<()> {
    if !smtp.enabled {
        return Err(anyhow!("SMTP 通知未启用"));
    }
    if smtp.host.trim().is_empty() || smtp.from_email.trim().is_empty() || smtp.to_email.trim().is_empty() {
        return Err(anyhow!("SMTP 主机、发件人或收件人配置不完整"));
    }

    let email = Message::builder()
        .from(smtp.from_email.parse().context("发件人邮箱格式无效")?)
        .to(smtp.to_email.parse().context("收件人邮箱格式无效")?)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(body.to_string())
        .context("构建邮件内容失败")?;

    let mut builder = if smtp.use_tls && smtp.port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&smtp.host)?
            .port(smtp.port)
    } else if smtp.use_tls {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&smtp.host)?
            .port(smtp.port)
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&smtp.host)
            .port(smtp.port)
    };

    if !smtp.username.trim().is_empty() {
        let creds = Credentials::new(smtp.username.clone(), smtp.password.clone());
        builder = builder.credentials(creds);
    }

    let mailer = builder.build();
    mailer.send(email).await.context("发送 SMTP 邮件失败")?;
    Ok(())
}

pub async fn send_webhook_alert(webhook: &WebhookConfig, event: &AlertEvent) -> Result<()> {
    let title = format!(
        "[A-Share Radar · {}] {} ({}) {}",
        event.severity.zh_label(),
        event.stock_name,
        event.symbol,
        event.title
    );
    let md = format!(
        "### {}\n- **级别**: {}\n- **标的**: {} ({})\n- **时间**: {}\n- **详情**: {}",
        event.title,
        event.severity.zh_label(),
        event.stock_name,
        event.symbol,
        event.triggered_at,
        event.description
    );
    let plain = format!(
        "{}\n级别: {}\n标的: {} ({})\n时间: {}\n详情: {}",
        event.title,
        event.severity.zh_label(),
        event.stock_name,
        event.symbol,
        event.triggered_at,
        event.description
    );
    send_webhook_payload(webhook, &title, &md, &plain, Some(event)).await
}

pub async fn send_test_webhook(webhook: &WebhookConfig) -> Result<()> {
    let title = "[A-Share Radar] 推送通道测试成功";
    let md = "### A-Share Radar Webhook 测试成功\n您的即时推送通道配置正常，盘中触发预警后将自动推送至此通道。";
    let plain = "A-Share Radar Webhook 测试成功：您的即时推送通道配置正常，盘中触发预警后将自动推送至此通道。";
    send_webhook_payload(webhook, title, md, plain, None).await
}

async fn send_webhook_payload(
    webhook: &WebhookConfig,
    title: &str,
    markdown: &str,
    plain: &str,
    event: Option<&AlertEvent>,
) -> Result<()> {
    if !webhook.enabled {
        return Err(anyhow!("Webhook 推送未启用"));
    }

    let provider = webhook.provider.trim().to_ascii_lowercase();
    let target_url = if provider == "pushplus" && webhook.url.trim().is_empty() {
        "https://www.pushplus.plus/send".to_string()
    } else {
        webhook.url.trim().to_string()
    };

    if target_url.is_empty() {
        return Err(anyhow!("Webhook 地址不能为空"));
    }
    if provider == "pushplus" && webhook.token.trim().is_empty() {
        return Err(anyhow!("PushPlus 推送需要填写 Token"));
    }

    let body = match provider.as_str() {
        "wecom" => serde_json::json!({
            "msgtype": "markdown",
            "markdown": { "content": markdown }
        }),
        "dingtalk" => serde_json::json!({
            "msgtype": "markdown",
            "markdown": { "title": title, "text": markdown }
        }),
        "feishu" => serde_json::json!({
            "msg_type": "text",
            "content": { "text": plain }
        }),
        "pushplus" => serde_json::json!({
            "token": webhook.token.trim(),
            "title": title,
            "content": markdown,
            "template": "markdown"
        }),
        "serverchan" => serde_json::json!({
            "title": title,
            "desp": markdown
        }),
        _ => serde_json::json!({
            "title": title,
            "content": plain,
            "markdown": markdown,
            "severity": event.map(|e| e.severity.as_str()).unwrap_or("test"),
            "symbol": event.map(|e| e.symbol.as_str()).unwrap_or(""),
            "triggered_at": event.map(|e| e.triggered_at.as_str()).unwrap_or("")
        }),
    };

    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(6))
        .build()
        .unwrap_or_else(|_| Client::new());

    let mut req = client.post(&target_url).json(&body);
    if !webhook.token.trim().is_empty() && provider == "custom" {
        req = req.bearer_auth(webhook.token.trim());
    }

    let resp = req.send().await.context("请求 Webhook 接口失败")?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("Webhook 返回 HTTP {status}: {text}"));
    }

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
        if let Some(errcode) = val.get("errcode").and_then(|v| v.as_i64()) {
            if errcode != 0 {
                let msg = val.get("errmsg").and_then(|v| v.as_str()).unwrap_or(&text);
                return Err(anyhow!("Webhook 返回错误 ({errcode}): {msg}"));
            }
        }
        if let Some(code) = val.get("code").and_then(|v| v.as_i64()) {
            if code != 0 && code != 200 {
                let msg = val.get("msg").and_then(|v| v.as_str()).unwrap_or(&text);
                return Err(anyhow!("Webhook 返回错误 ({code}): {msg}"));
            }
        }
    }

    Ok(())
}
