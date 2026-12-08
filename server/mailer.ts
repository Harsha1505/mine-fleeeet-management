import nodemailer from 'nodemailer';

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
}

export async function sendPasswordResetEmail(params: {
  toEmail: string;
  fullName: string;
  resetCode: string;
  expiresMinutes: number;
}): Promise<{ sent: boolean; reason?: string }> {
  if (!isSmtpConfigured()) {
    return { sent: false, reason: 'SMTP not configured on server' };
  }

  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER!.trim();
  const pass = process.env.SMTP_PASS!.trim();
  const from = process.env.SMTP_FROM?.trim() || user;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from: `StrataOps Security <${from}>`,
    to: params.toEmail,
    subject: 'StrataOps Password Reset Code',
    text: [
      `Hello ${params.fullName},`,
      '',
      'A password reset was requested for your StrataOps account.',
      `Your one-time reset code is: ${params.resetCode}`,
      `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
      '',
      'If you did not request this reset, you can safely ignore this email.',
    ].join('\n'),
  });

  return { sent: true };
}
