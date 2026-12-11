import { outboundDlp as createScanner } from '../../../packages/api-client/src/commercial-share-export.js'
import { ControlPlaneApiError } from '../errors.js'

/** Enforce the scanner result at every export boundary, including offline downloads. */
export function outboundDlp(terms: readonly string[] = []) {
  const scanner = createScanner(terms)
  return {
    ...scanner,
    assertSafe(output: string) {
      scanner.scan(output)
      if (!scanner.report.passed) {
        throw new ControlPlaneApiError(
          422,
          'dlp_redaction_blocked',
          'High-risk material remains after redaction.',
          false,
          'review_source',
          undefined,
          { report: scanner.report },
        )
      }
    },
  }
}
