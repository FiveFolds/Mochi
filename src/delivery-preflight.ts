/** Certified by the fixed delivery callback before marking a network send attempt. */
export class DeliveryPreflightError extends Error {
 constructor(error:unknown){super(error instanceof Error?error.message:'Delivery preflight failed');this.name='DeliveryPreflightError';}
}
/** The platform answered that the message was not sent (refused before or by the server): nothing reached the chat, so a
 * plain retry or a failure notice cannot duplicate anything. Unlike an unconfirmed delivery, which is never retried. */
export class DeliveryRefusedError extends Error {
 constructor(message='The platform refused the message; nothing was sent'){super(message);this.name='DeliveryRefusedError';}
}
