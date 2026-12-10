// Optional transactional email. Works with Brevo's free tier after a sender is verified.
// If not configured, the application still records in-dashboard notifications.
export async function sendEmail({ to, name = '', subject, text }) {
  const apiKey = process.env.BREVO_API_KEY;
  const fromEmail = process.env.MAIL_FROM;
  const fromName = process.env.MAIL_FROM_NAME || 'Bharat Financial Services';
  if (!apiKey || !fromEmail || !to || !subject || !text) return { sent: false, skipped: true };
  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'accept': 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: fromName, email: fromEmail },
        to: [{ email: to, ...(name ? { name } : {}) }],
        subject,
        textContent: text,
      }),
    });
    if (!response.ok) {
      const details = await response.text().catch(() => '');
      console.error('Brevo email failed', response.status, details.slice(0,500));
      return { sent: false, error: `Brevo returned ${response.status}` };
    }
    return { sent: true };
  } catch (error) {
    console.error('Brevo email exception', error);
    return { sent: false, error: error.message };
  }
}
