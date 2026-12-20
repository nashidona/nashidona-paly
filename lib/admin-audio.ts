import {
  CopyObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { approvedMediaBase } from './approved-media';

export const maxAudioBytes = 100 * 1024 * 1024;

function storage() {
  const { B2_S3_ENDPOINT, B2_REGION, B2_KEY_ID, B2_APPLICATION_KEY, B2_DRAFT_BUCKET } = process.env;
  if (!B2_S3_ENDPOINT || !B2_REGION || !B2_KEY_ID || !B2_APPLICATION_KEY || !B2_DRAFT_BUCKET) {
    throw new Error('storage_not_configured');
  }
  const connect = (accessKeyId: string, secretAccessKey: string) => new S3Client({
      endpoint: B2_S3_ENDPOINT, region: B2_REGION, forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId, secretAccessKey },
    });
  return { bucket: B2_DRAFT_BUCKET, client: connect(B2_KEY_ID, B2_APPLICATION_KEY), connect };
}

export async function signUpload(key: string, size: number) {
  const { client, bucket } = storage();
  return getSignedUrl(client, new PutObjectCommand({
    Bucket: bucket, Key: key, ContentType: 'audio/mpeg', ContentLength: size,
  }), { expiresIn: 300, signableHeaders: new Set(['content-type', 'content-length']) });
}

export async function confirmAudio(key: string, size: number) {
  const { client, bucket } = storage();
  const info = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  if (!info.VersionId || info.ContentLength !== size || info.ContentType !== 'audio/mpeg') {
    throw new Error('invalid_audio_upload');
  }
  const bytes = await client.send(new GetObjectCommand({
    Bucket: bucket, Key: key, VersionId: info.VersionId, Range: 'bytes=0-9',
  }));
  const header = await bytes.Body?.transformToByteArray();
  const id3 = header?.[0] === 73 && header[1] === 68 && header[2] === 51;
  const frame = header && header[0] === 255 && (header[1] & 0xe0) === 0xe0;
  if (!id3 && !frame) throw new Error('invalid_audio_upload');
  return info.VersionId;
}

export async function signPreview(key: string, version: string) {
  const { client, bucket } = storage();
  return getSignedUrl(client, new GetObjectCommand({
    Bucket: bucket, Key: key, VersionId: version,
  }), { expiresIn: 300 });
}

export async function publishAudio(key: string, version: string) {
  const { client, bucket, connect } = storage();
  const publicBucket = process.env.B2_PUBLIC_BUCKET;
  const base = approvedMediaBase();
  if (!publicBucket || publicBucket === bucket || !base) throw new Error('storage_not_configured');
  const name = `${randomUUID()}.mp3`;
  const keyId = process.env.B2_PUBLIC_KEY_ID;
  const applicationKey = process.env.B2_PUBLIC_APPLICATION_KEY;
  if (keyId || applicationKey) {
    if (!keyId || !applicationKey) throw new Error('storage_not_configured');
    const publisher = connect(keyId, applicationKey);
    const source = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: version }));
    try {
      if (source.VersionId !== version || !source.Body || !source.ContentLength ||
          source.ContentLength > maxAudioBytes || source.ContentType !== 'audio/mpeg') {
        throw new Error('invalid_audio_upload');
      }
      // Read the reviewed version using the private bucket key and write with the public bucket key.
      await publisher.send(new PutObjectCommand({
        Bucket: publicBucket, Key: `approved/${name}`, Body: source.Body,
        ContentLength: source.ContentLength, ContentType: 'audio/mpeg',
      }));
      return base + name;
    } finally {
      if (source.Body && 'destroy' in source.Body && typeof source.Body.destroy === 'function') {
        source.Body.destroy();
      }
      publisher.destroy();
    }
  }
  const copied = await client.send(new CopyObjectCommand({
    Bucket: publicBucket, Key: `approved/${name}`,
    CopySource: `${bucket}/${key}?versionId=${encodeURIComponent(version)}`,
    MetadataDirective: 'REPLACE', ContentType: 'audio/mpeg',
  }));
  if (copied.CopySourceVersionId !== version) throw new Error('copy_version_mismatch');
  return base + name;
}
