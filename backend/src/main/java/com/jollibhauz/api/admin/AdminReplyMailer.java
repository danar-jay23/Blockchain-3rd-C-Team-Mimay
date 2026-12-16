package com.jollibhauz.api.admin;

import static java.util.Objects.requireNonNull;

import jakarta.mail.MessagingException;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import java.io.UnsupportedEncodingException;
import java.nio.charset.StandardCharsets;
import java.time.Year;
import java.time.ZoneId;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.mail.MailException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.HtmlUtils;

@Service
public class AdminReplyMailer {
    private static final String REPLY_HTML = """
            <!doctype html>
            <html lang="en">
            <head>
              <meta charset="utf-8">
              <meta name="viewport" content="width=device-width, initial-scale=1">
            </head>
            <body style="margin:0;background-color:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
              <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0"
                     style="background-color:#f3f4f6;">
                <tr>
                  <td align="center" style="padding:20px 16px;">
                    <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0"
                           style="max-width:600px;background-color:#f8f9fa;">
                      <tr>
                        <td align="center" style="padding:38px 24px;color:#111827;">
                          <h1 style="margin:0;font-size:28px;line-height:1.25;">JolliBHauz</h1>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding:38px 32px;background-color:#ffffff;border-radius:8px;
                                   color:#334155;font-size:17px;line-height:1.6;overflow-wrap:anywhere;">
                          <h2 style="margin:0 0 18px;color:#111827;font-size:24px;line-height:1.3;">%s</h2>
                          <p style="margin:0 0 20px;">Thank you for your inquiry.</p>
                          <p style="margin:0 0 20px;word-break:break-word;">%s</p>
                          <p style="margin:0;">JolliBHauz Team</p>
                        </td>
                      </tr>
                      <tr>
                        <td align="center" style="padding:38px 24px;color:#475569;font-size:14px;line-height:1.5;">
                          © %d JolliBHauz. All rights reserved.
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </body>
            </html>
            """;

    private final ObjectProvider<JavaMailSender> mailSender;
    private final String from;

    public AdminReplyMailer(ObjectProvider<JavaMailSender> mailSender, @Value("${app.mail.from}") String from) {
        this.mailSender = mailSender;
        this.from = from;
    }

    public void send(String recipient, String guestName, String subject, String body) {
        InternetAddress to;
        try {
            to = mailbox(recipient);
        } catch (AddressException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "This message has no valid email address.");
        }
        JavaMailSender sender = mailSender.getIfAvailable();
        if (sender == null || from.isBlank()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Email sending is not configured.");
        }
        try {
            MimeMessageHelper email = new MimeMessageHelper(sender.createMimeMessage(),
                    MimeMessageHelper.MULTIPART_MODE_RELATED, StandardCharsets.UTF_8.name());
            email.setFrom(requireNonNull(mailbox(from.strip()).getAddress()), "Jolli Bhauz");
            email.setTo(requireNonNull(to));
            email.setSubject(requireNonNull(subject));
            setReplyContent(email, guestName, body);
            sender.send(email.getMimeMessage());
        } catch (MessagingException | MailException | UnsupportedEncodingException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                    "The mail server did not confirm this reply. Check the mail configuration before trying again.");
        }
    }

    private static void setReplyContent(MimeMessageHelper email, String guestName, String body)
            throws MessagingException {
        String greeting = guestName == null || guestName.isBlank() ? "Hello," : "Hello " + guestName.strip() + ",";
        String reply = body.replace("\r\n", "\n").replace('\r', '\n');
        int year = Year.now(ZoneId.of("Asia/Manila")).getValue();
        String plainText = """
                JolliBHauz

                %s

                Thank you for your inquiry.

                %s

                JolliBHauz Team

                © %d JolliBHauz. All rights reserved.
                """.formatted(greeting, reply, year);
        String html = REPLY_HTML.formatted(
                HtmlUtils.htmlEscape(greeting, "UTF-8"),
                HtmlUtils.htmlEscape(requireNonNull(reply), "UTF-8").replace("\n", "<br>"),
                year);
        email.setText(requireNonNull(plainText), requireNonNull(html));
    }

    private static InternetAddress mailbox(String value) throws AddressException {
        if (value == null || value.isBlank() || value.indexOf('@') < 1) {
            throw new AddressException("Expected one email address");
        }
        InternetAddress address = new InternetAddress(value, true);
        if (address.isGroup() || !value.equals(address.getAddress())) {
            throw new AddressException("Expected one email address");
        }
        address.validate();
        return address;
    }
}
