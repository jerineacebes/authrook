use super::*;
use lettre::{
    Message, SmtpTransport, Transport, message::Mailbox,
    transport::smtp::authentication::Credentials,
};

pub struct Sender {
    transport: SmtpTransport,
    from: Mailbox,
}

impl Sender {
    pub fn new(local: bool) -> anyhow::Result<Self> {
        let host = var("SMTP_HOST")?;
        let transport = match var("SMTP_MODE").as_deref() {
            Ok("capture") if local => SmtpTransport::builder_dangerous(host).port(1025),
            Ok("starttls") => SmtpTransport::starttls_relay(&host)?.credentials(Credentials::new(
                var("SMTP_USERNAME")?,
                var("SMTP_PASSWORD")?,
            )),
            _ => anyhow::bail!("Use SMTP_MODE=starttls or capture on loopback only"),
        }
        .timeout(Some(Duration::from_secs(8)))
        .build();
        Ok(Self {
            transport,
            from: var("SMTP_FROM")?.parse()?,
        })
    }
}
pub async fn send(email: String, body: String) -> anyhow::Result<()> {
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let sender = &config().mail;
        let msg = Message::builder()
            .from(sender.from.clone())
            .to(Mailbox::new(None, email.parse()?))
            .subject("Set your password")
            .body(body)?;
        sender.transport.send(&msg)?;
        Ok(())
    })
    .await?
}
