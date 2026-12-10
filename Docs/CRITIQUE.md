# Haggle Street critique log

## Round 1 (autoplay, short day)
Scores: fidelity 7, look 7, characters 6, feel 6, clarity 7.
Faults and fixes:
- Shoppers rarely reached the player's far stall -> shoppers now enter from both ends of the street.
- Autoplay lost money (bought dear stock) -> bot buys cheap crates and keeps coins for decor; last run made +14 profit.
- Walk-away neighbour check never fired (neighbour "busy" filter) -> shoppers always glance at the neighbouring stall.
- Close timer showed 166:33 in autoplay -> holds at 0:00.
Last autoplay: `[autoplay]` run reached Close at about 75 s and held the end card.
HUD: smallest XAML font 40 (share-card footer); labels read at phone size; no overlaps or clipped text in the Delivery, Set up, Haggle and Close panels.
Still to improve: per-move haggle feedback (floating text), more motion on the street, more critique rounds.
