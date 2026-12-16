import type { PostMediaKind, PostStatus } from './organization-post.constants.js';

export interface PostRow {
  id: string;
  organization_id: string;
  title: string | null;
  body: string;
  status: PostStatus;
  pinned: boolean;
  view_count: number;
  published_at: Date | null;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface PostMediaRow {
  id: string;
  post_id: string;
  organization_id: string;
  kind: PostMediaKind;
  storage_key: string;
  file_name: string;
  mime_type: string;
  size_bytes: string | number;
  position: number;
}

/** A verified attachment, ready to store. */
export interface PostMediaInput {
  kind: PostMediaKind;
  storageKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface PostMediaDTO {
  /** Opaque — sent back on edit to keep an existing attachment. */
  storageKey: string;
  kind: PostMediaKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  /** Short-lived signed GET URL. */
  url: string;
}

export interface PostAuthorDTO {
  organizationId: string;
  name: string;
  logoUrl: string | null;
}

export interface PostDTO {
  id: string;
  organizationId: string;
  author: PostAuthorDTO;
  title: string | null;
  body: string;
  status: PostStatus;
  pinned: boolean;
  viewCount: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  media: PostMediaDTO[];
  likeCount: number;
  commentCount: number;
  /** Whether the signed-in caller liked it (always false on management reads). */
  likedByMe: boolean;
}

export interface PostCommentRow {
  id: string;
  post_id: string;
  organization_id: string;
  user_id: string;
  body: string;
  created_at: Date;
  updated_at: Date;
}

export interface PostCommentDTO {
  id: string;
  postId: string;
  author: { userId: string; name: string; avatarUrl: string | null };
  body: string;
  createdAt: string;
  /** The caller wrote it (the public view offers "delete" on these). */
  mine: boolean;
}

export interface PostEngagement {
  likeCount: number;
  commentCount: number;
  likedByMe: boolean;
}

export interface PostStatsDTO {
  published: number;
  drafts: number;
  pinned: number;
}
