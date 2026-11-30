import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { t } from '../i18n';
import type { ProductReview } from '../types';

export function ProductReviews({ productId }: { productId: string }) {
  const [reviews, setReviews] = useState<ProductReview[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [number, setNumber] = useState('');
  const [token, setToken] = useState('');
  const [author, setAuthor] = useState('');
  const [rating, setRating] = useState(5);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  useEffect(() => {
    let active = true;
    setReviews(null);
    setLoadError('');
    api.listReviews(productId).then((result) => {
      if (active) setReviews(result);
    }).catch((error: unknown) => {
      if (active) setLoadError(error instanceof ApiError ? error.message : t('Could not load reviews.'));
    });
    return () => { active = false; };
  }, [productId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.submitReview({ productId, number: number.trim(), token: token.trim(), author, rating, text });
      setMessage({ error: false, text: t('Thank you. Your review is awaiting moderation.') });
      setToken('');
      setText('');
    } catch (error) {
      setMessage({ error: true, text: error instanceof ApiError && error.status === 404
        ? t('A delivered order containing this product and its tracking code are required.')
        : error instanceof ApiError && error.status === 409
          ? t('This order already has a review for this product.')
          : error instanceof ApiError ? error.message : t('Could not submit the review.') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>{t('Customer reviews')}</h2>
      {loadError ? <p role="alert">{loadError}</p> : reviews === null ? <p>{t('Loading…')}</p> : reviews.length === 0
        ? <p>{t('No reviews yet.')}</p>
        : <ul>{reviews.map((review) => <li key={review.id}>
          <strong>{review.author}</strong> — {review.rating}/5 <p>{review.text}</p>
        </li>)}</ul>}
      <h3>{t('Write a review')}</h3>
      <p className="muted">{t('Reviews require a delivered order and are moderated before publication.')}</p>
      <form onSubmit={(event) => void submit(event)}>
        <label className="field"><span>{t('Order number')}</span><input disabled={busy} required maxLength={100} value={number} onChange={(event) => setNumber(event.target.value)} /></label>
        <label className="field"><span>{t('Tracking code')}</span><input disabled={busy} required maxLength={43} autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} /></label>
        <label className="field"><span>{t('Display name')}</span><input disabled={busy} required maxLength={80} value={author} onChange={(event) => setAuthor(event.target.value)} /></label>
        <label className="field"><span>{t('Rating')}</span>
          <select disabled={busy} value={rating} onChange={(event) => setRating(Number(event.target.value))}>
            {[5, 4, 3, 2, 1].map((value) => <option value={value} key={value}>{value}/5</option>)}
          </select>
        </label>
        <label className="field"><span>{t('Review')}</span><textarea disabled={busy} required maxLength={2000} value={text} onChange={(event) => setText(event.target.value)} /></label>
        <button className="btn btn--primary" disabled={busy}>{t('Submit review')}</button>
      </form>
      {message && <p className={`banner banner--${message.error ? 'error' : 'success'}`} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </section>
  );
}
