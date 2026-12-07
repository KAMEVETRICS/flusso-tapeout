"use client";

import { Copy, DownloadSimple } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { assetBodyText, postImages } from "@/lib/deliverable-text";
import type { DeliveryPack } from "@/lib/schemas";

type Post = { id: string; platform: string; title: string; text: string; images: Array<{ id: string; altText: string }> };

// The campaign's posts, once its loop has finished (published, or held and refunded): the text the
// receipt hashed, with a copy button for each, each post's images, and the content pack to download.
export function Deliverables({ campaignId }: { campaignId: string }) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    api<{ pack: DeliveryPack }>(`/api/campaigns/${campaignId}`)
      .then(({ pack }) => {
        if (!stopped) setPosts(pack.assets.map((asset) => ({ id: asset.id, platform: asset.platform, title: asset.title, text: assetBodyText(asset), images: postImages(pack, asset.id) })));
      })
      .catch((failure) => {
        if (!stopped) setError(errorText(failure));
      });
    return () => {
      stopped = true;
    };
  }, [campaignId]);

  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!posts) return <p className="muted">Loading the posts…</p>;
  return (
    <div className="deliverables">
      <p>
        <a className="btn btn-outline" href={`/api/campaigns/${campaignId}/exports/content-pack`}>
          <DownloadSimple size={15} /> Download the content pack
        </a>
      </p>
      <p className="muted">The receipt covers the posts' text. Images are made after the checks pass and are not part of the receipt.</p>
      {posts.map((post) => (
        <article key={post.id} className="deliverable">
          <header className="deliverable-head">
            <span className="pill">{post.platform}</span>
            <strong>{post.title}</strong>
            <button className="btn btn-outline" onClick={() => navigator.clipboard?.writeText(post.text)} aria-label={`Copy the ${post.platform} post`}>
              <Copy size={15} />
            </button>
          </header>
          <pre className="deliverable-text">{post.text}</pre>
          {post.images.map((image) => {
            const src = `/api/campaigns/${campaignId}/visuals/${encodeURIComponent(image.id)}`;
            return (
              <figure key={image.id} className="deliverable-image">
                {/* eslint-disable-next-line @next/next/no-img-element -- a signed-in, private image route */}
                <img src={src} alt={image.altText} loading="lazy" />
                <figcaption>
                  <a className="btn btn-outline" href={src} download={`${post.id}-${image.id}`}><DownloadSimple size={15} /> Download image</a>
                </figcaption>
              </figure>
            );
          })}
        </article>
      ))}
    </div>
  );
}
