use anyhow::{anyhow, Context, Result};
use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::models::{AlertEvent, SmtpConfig};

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
