# asset-upload Specification

## Purpose
Define the behavioral contract and invariants for asset upload in Lares, covering Control plane SHALL accept owner uploads through an allow-list; Bot appearance SHALL reference only own model artifacts; Chat messages SHALL carry owner-checked attachments.
## Requirements
### Requirement: Control plane SHALL accept owner uploads through an allow-list
The control plane SHALL accept `POST /v1/artifacts` raw-byte uploads only for allow-listed MIME types whose magic bytes match, within `limits.max_artifact_bytes`, and SHALL store them as `private` artifacts of the uploading owner.

#### Scenario: GLB upload and replay
- **WHEN** an owner uploads a valid glTF 2.0 binary with `Content-Type: model/gltf-binary` and an Idempotency-Key
- **THEN** the control plane SHALL answer 201 with a `model` artifact whose sensitivity is `private`
- **AND** the same request again SHALL answer 200 with `replayed = true` and the same artifact ref

#### Scenario: Declared type does not match content
- **WHEN** the body does not start with the magic bytes of the declared MIME
- **THEN** the control plane SHALL answer 415 `content_mismatch` and store nothing

#### Scenario: Oversized body
- **WHEN** `Content-Length` or the actual body exceeds `max_artifact_bytes`
- **THEN** the control plane SHALL answer 413 `artifact_too_large`

### Requirement: Bot appearance SHALL reference only own model artifacts
The control plane SHALL accept `model_ref` only for the owner's own `model` artifacts, and SHALL accept `model_rig` and `clip:` bindings only together with `model_ref`.

#### Scenario: Cross-owner model reference
- **WHEN** a PATCH sets `model_ref` to an artifact of another owner
- **THEN** the control plane SHALL answer 404 and keep the appearance unchanged

### Requirement: Chat messages SHALL carry owner-checked attachments
The control plane SHALL accept `attachments` on bot and team messages, dedupe them, limit them to `max_message_attachments`, require each to be the sender's own artifact, and include them in the idempotency digest.

#### Scenario: Same key with different attachments
- **WHEN** a message is replayed with the same Idempotency-Key but different attachments
- **THEN** the control plane SHALL answer 409 `idempotency_conflict`

