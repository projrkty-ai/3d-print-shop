import { Link } from 'react-router';
import { t } from '../i18n';
import { useShownOnPage } from '../store/LastOrderContext';

interface Props {
  order: { number: string; trackingToken: string; changesIgnored?: boolean };
}

/** The tracking code of an order just placed (shown only now), with the way to follow the order. */
export function OrderTracking({ order }: Props) {
  useShownOnPage(order.number);
  return (
    <>
      <p>{t("Save this tracking code before closing this tab:")} <strong className="mono">{order.trackingToken}</strong></p>
      {order.changesIgnored && (
        <p>{t("This order was placed by your earlier attempt. Later changes are not part of it; contact us to change the order, or order again.")}</p>
      )}
      <p><Link to="/track-order">{t("Track your order")}</Link></p>
    </>
  );
}
