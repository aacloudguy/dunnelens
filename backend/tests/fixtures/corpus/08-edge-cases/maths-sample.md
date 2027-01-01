# Counting, Chance and Area

## Chapter 1: Counting Without Listing

Counting is the oldest kind of mathematics, and also the one most often done badly. When a shop sells a notebook for \$5 and a pen for \$2, nobody needs algebra to find that three notebooks and two pens cost \$19. The trouble starts when the things to be counted cannot be listed one by one. A committee of $k$ people chosen from $n$ candidates is such a thing: for even modest numbers the list is far too long to write down, yet the count is easy once the right rule is known.

The rule is the binomial coefficient. The number of ways to choose $k$ items from $n$, when order does not matter, is

$$\binom{n}{k} = \frac{n!}{k!\,(n-k)!}.$$

The factorial $n! = 1 \cdot 2 \cdots n$ grows quickly. For $n = 10$ and $k = 3$ the formula gives $\binom{10}{3} = 120$, which is small enough to check by hand. The same rule explains Pascal's triangle, where each entry is the sum of the two above it: $\binom{n}{k} = \binom{n-1}{k-1} + \binom{n-1}{k}$. Readers who prefer words may read the identity as follows. Either the first candidate is on the committee, or the first candidate is not.

A second rule counts arrangements in which order does matter. The number of ordered lists of $k$ distinct items drawn from $n$ is \(n(n-1)\cdots(n-k+1)\), which equals $\binom{n}{k}\,k!$. The two rules together cover most of the counting a reader meets outside a mathematics course, and the habit of asking whether order matters is worth more than either formula.

## Chapter 2: Chance

Probability takes counting one step further. If every outcome of an experiment is equally likely, the probability of an event $A$ is the share of outcomes in which it happens. Two events are called independent when knowing that one happened tells us nothing about the other, and in that case

$$
P(A \cap B) = P(A)\,P(B).
$$

The definition looks innocent, but it is often misapplied. Two draws from a deck without replacement are not independent. The first card changes what is left for the second. A careful reader checks the assumption before multiplying, because the formula gives a confident answer whether or not it applies.

The expected value of a random quantity $X$ is its long-run average, written $E[X] = \sum_i x_i \, p_i$ for a quantity taking value $x_i$ with probability $p_i$. For a fair six-sided die the expected value is $3.5$, a number the die can never show. Expectation is a statement about averages over many trials, not a prediction about the next one. Gamblers who forget this pay for the lesson, often more than \$100 at a time.

| Quantity | Symbol | Fair die |
|---|---|---|
| Expected value | $E[X]$ | 3.5 |
| Variance | $\operatorname{Var}(X)$ | $35/12$ |
| Absolute deviation | $E\lvert X - 3.5 \rvert$ | 1.5 |

The variance measures how far the outcomes spread around the mean: \[\operatorname{Var}(X) = E\big[(X - E[X])^2\big] = E[X^2] - E[X]^2.\] It is never negative, and it is zero only when the quantity never varies. Its square root, the standard deviation, is measured in the same units as the quantity itself, which is why it is the number usually quoted.

## Chapter 3: Area

The area of a circle of radius $r$ is $\pi r^2$, a result known in some form for more than two thousand years. Archimedes bounded it by drawing polygons inside and outside the circle and doubling the number of sides until the gap was as small as he wished. The method is a forerunner of the integral, which defines area under a curve as a limit of sums of thin strips:

$$\int_a^b f(x)\,dx = \lim_{n \to \infty} \sum_{i=1}^{n} f(x_i)\,\Delta x.$$

For the parabola $f(x) = x^2$ on the interval from $0$ to $1$ the strips can be added exactly, and the limit is $\int_0^1 x^2\,dx = \tfrac{1}{3}$. The answer surprised early readers, who expected a curve to resist so simple a fraction. It is a reminder that a good method can make a hard question routine.

Areas also behave predictably under scaling. If every length in a figure is multiplied by $s$, every area is multiplied by $s^2$. A map drawn at half the size uses a quarter of the paper, and a garden twice as wide and twice as long needs four times as much seed. This one rule, written $A' = s^2 A$, settles a surprising number of practical arguments.
