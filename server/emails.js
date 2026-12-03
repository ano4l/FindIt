// The text of every email FindIt sends. Each template returns { subject, text } (and later html), so the
// wording lives in one place and routes only decide who gets what.

export const emails = {
  verify: ({ name, link }) => ({
    subject: "Confirm your FindIt email address",
    text: `Hi ${name},\n\nConfirm your email to finish creating your FindIt account:\n${link}\n\nThis link works for 48 hours. If you didn't sign up, you can ignore this email.`,
  }),
  alreadyRegistered: ({ siteUrl }) => ({
    subject: "You already have a FindIt account",
    text: `Hi,\n\nSomeone tried to sign up with this email, but you already have an account. You can sign in or reset your password at ${siteUrl}.`,
  }),
  reset: ({ name, link }) => ({
    subject: "Reset your FindIt password",
    text: `Hi ${name},\n\nChoose a new password here:\n${link}\n\nThis link works for 1 hour. If you didn't ask for this, ignore this email.`,
  }),
  // Sent to the FindIt team; replying goes to the person who wrote.
  contact: ({ name, email, topic, message }) => ({
    subject: `FindIt enquiry (${topic}) from ${name}`,
    text: `From: ${name} <${email}>\nTopic: ${topic}\n\n${message}`,
  }),
};
