-- 최근 30일 장바구니 이탈 고객을 구매 이력으로 3개 세그먼트로 나눈다
WITH abandoned AS (
  SELECT user_id, MAX(cart_added_at) AS last_cart
  FROM cart_events
  WHERE cart_added_at >= CURRENT_DATE - INTERVAL '30 days'
    AND order_id IS NULL
  GROUP BY user_id
)
SELECT a.user_id,
       CASE WHEN COUNT(o.order_id) = 0 THEN 'new'
            WHEN COUNT(o.order_id) < 3 THEN 'light'
            ELSE 'repeat' END AS segment
FROM abandoned a
LEFT JOIN orders o ON o.user_id = a.user_id
GROUP BY a.user_id;
