import { z } from "zod";

export const PolicyRuleNodeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  category: z.enum([
    "resume_grounding",
    "blind_redaction",
    "difficulty_gate",
    "compliance_boundary",
  ]),
  expression: z.string().trim().min(2).max(500),
  dependsOn: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
  failClosed: z.boolean().default(true),
});

export const ResumeClaimSchema = z.object({
  claimId: z.string().trim().min(1).max(64),
  section: z.enum(["experience", "project", "education", "skills"]),
  excerpt: z.string().trim().min(5).max(1000),
  skills: z.array(z.string().trim().min(1).max(64)).min(1).max(16),
});

export const CreateQuestionBankSchema = z.object({
  resumeDigestSha256: z.string().regex(/^[a-f0-9]{64}$/i, "Must be a 64-char SHA-256 hex digest"),
  targetRole: z.string().trim().min(2).max(120),
  blindRedaction: z.boolean().default(true),
  claims: z.array(ResumeClaimSchema).min(1).max(25),
  policyRules: z.array(PolicyRuleNodeSchema).min(1).max(32),
  ed25519SignatureBase64: z.string().trim().min(16).optional(),
  ed25519PublicKeyPem: z.string().trim().min(32).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateQuestionBankSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  claims: z.array(ResumeClaimSchema).min(1).max(25).optional(),
  policyRules: z.array(PolicyRuleNodeSchema).min(1).max(32).optional(),
  reviewerApprovalNote: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeleteQuestionBankSchema = z.object({
  id: z.string().uuid(),
});

export type PolicyRuleNode = z.infer<typeof PolicyRuleNodeSchema>;
export type ResumeClaim = z.infer<typeof ResumeClaimSchema>;
export type CreateQuestionBankInput = z.infer<typeof CreateQuestionBankSchema>;
export type UpdateQuestionBankInput = z.infer<typeof UpdateQuestionBankSchema>;

export interface GroundedInterviewQuestion {
  questionId: string;
  claimId: string;
  prompt: string;
  expectedSignals: string[];
  groundedDigest: string;
}

export interface AuditChainLink {
  payloadDigest?: string;
  sequence: number;
  prevHash: string;
  entryHash: string;
  action: string;
  recordedAt: string;
}

export interface QuestionBankPayload {
  resumeDigestSha256: string;
  targetRole: string;
  blindRedaction: boolean;
  claims: ResumeClaim[];
  policyRules: PolicyRuleNode[];
  evaluatedRuleOrder: string[];
  signatureVerified: boolean;
  questions: GroundedInterviewQuestion[];
  auditChain: AuditChainLink[];
  reviewerApprovalNote?: string;
  degradedMode: boolean;
  fallbackReason?: string;
}
