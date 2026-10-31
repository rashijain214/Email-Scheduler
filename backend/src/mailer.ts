import nodemailer, { Transporter } from "nodemailer";
let transporter: Transporter | undefined;

async function getTransporter() {
  if (transporter) return transporter;
  const auth = process.env.ETHEREAL_USER && process.env.ETHEREAL_PASS
    ? { user: process.env.ETHEREAL_USER, pass: process.env.ETHEREAL_PASS }
    : (process.env.ETHEREAL_AUTO_CREATE === "true" ? (await nodemailer.createTestAccount()) : undefined);
  if (!auth) throw new Error("Configure ETHEREAL_USER/ETHEREAL_PASS or ETHEREAL_AUTO_CREATE=true");
  transporter = nodemailer.createTransport({ host: "smtp.ethereal.email", port: 587, secure: false, auth });
  return transporter;
}

export async function sendEmail(email: { recipient: string; sender: string; subject: string; body: string; messageId: string }) {
  const info = await (await getTransporter()).sendMail({
    from: email.sender,
    to: email.recipient,
    subject: email.subject,
    text: email.body,
    messageId: email.messageId,
  });
  return nodemailer.getTestMessageUrl(info);
}
