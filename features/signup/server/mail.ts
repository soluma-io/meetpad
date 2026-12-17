import { type Cipher, cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { enqueueSignupEmail } from "@/lib/jobs/enqueue";
import { type EmailRequest, sealEmail } from "@/lib/jobs/queues";

/**
 * Mail from the sign-up host (ADR-0024), which has no organization. Its jobs are sealed for a name
 * no organization can have, so nothing sealed for an organization opens here, or the other way round.
 */
export const signupCipher = (cipher: Cipher): Cipher => cipher.forOrganization("*signup");

export const sendSignupEmail = (request: EmailRequest): Promise<void> => enqueueSignupEmail(sealEmail(signupCipher(cipherFromEnv(getEnv())), request));
