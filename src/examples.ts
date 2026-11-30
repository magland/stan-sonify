// Example models, ordered from simple to more involved, then real-data models. Each says
// what to listen for.

export interface Example {
  id: string
  title: string
  description: string
  code: string
  data?: Record<string, unknown>  // inline data, or
  dataUrl?: string                // data fetched from this path under public/ (large data sets)
  draws?: number                  // draws per chain to start with
  channels?: string[]             // quantities for the channels, lowest octave first
  scatter?: [string, string]      // scatter plot x and y
}

const threeModesCode = `// A mixture of K Gaussian "blobs" in D dimensions: a posterior with K separate modes.
// The modes differ in location, width and weight. Here they sit at the corners of a
// triangle in a plane tilted through all five coordinates, so no single coordinate
// separates them.
data {
  int<lower=1> K;
  int<lower=1> D;
  array[K] vector[D] center;
  vector<lower=0>[K] scale;
  simplex[K] weight;
}
parameters {
  vector[D] x;
}
model {
  vector[K] lp;
  for (k in 1:K)
    lp[k] = log(weight[k]) + normal_lpdf(x | center[k], scale[k]);
  target += log_sum_exp(lp);
}
`

export const EXAMPLES: Example[] = [
  {
    id: 'normal',
    title: 'Independent normals',
    description: 'Five independent standard normals: the reference for good mixing.',
    code: `parameters {
  vector[5] x;
}
model {
  x ~ std_normal();
}
`,
    data: {},
  },
  {
    id: 'correlated',
    title: 'Strongly correlated pair',
    description: 'b tracks a closely (correlation ≈ 0.995): the pair moves together and wanders slowly.',
    code: `parameters {
  real a;
  real b;
  vector[3] z;
}
model {
  a ~ normal(0, 1);
  b ~ normal(a, 0.1);  // b stays within about 0.1 of a
  z ~ std_normal();
}
`,
    data: {},
  },
  {
    id: 'eightSchools',
    title: 'Eight schools (non-centered)',
    description: 'Hierarchical model, non-centered: one mode, all chains alike.',
    code: `data {
  int<lower=0> J;
  array[J] real y;
  array[J] real<lower=0> sigma;
}
parameters {
  real mu;
  real<lower=0> tau;
  vector[J] theta_raw;
}
transformed parameters {
  vector[J] theta = mu + tau * theta_raw;
}
model {
  mu ~ normal(0, 5);
  tau ~ cauchy(0, 5);
  theta_raw ~ std_normal();
  y ~ normal(theta, sigma);
}
`,
    data: { J: 8, y: [28, 8, -3, 7, -1, 1, 18, 12], sigma: [15, 10, 16, 11, 9, 11, 10, 18] },
  },
  {
    id: 'eightSchoolsCentered',
    title: 'Eight schools (centered: a funnel)',
    description: 'Same model, centered: a funnel in which tau gets stuck low.',
    code: `data {
  int<lower=0> J;
  array[J] real y;
  array[J] real<lower=0> sigma;
}
parameters {
  real mu;
  real<lower=0> tau;
  vector[J] theta;
}
model {
  mu ~ normal(0, 5);
  tau ~ cauchy(0, 5);
  theta ~ normal(mu, tau);
  y ~ normal(theta, sigma);
}
`,
    data: { J: 8, y: [28, 8, -3, 7, -1, 1, 18, 12], sigma: [15, 10, 16, 11, 9, 11, 10, 18] },
  },
  {
    id: 'threeModes',
    title: 'Three modes, mixing well',
    description: 'Three modes; chains hop between them often.',
    code: threeModesCode,
    data: {
      K: 3, D: 5,
      center: [[-1.669, -1.677, 0.813, 0.857, 1.159], [0.957, 1.607, -1.854, 0.946, 0.709], [0.711, 0.07, 1.041, -1.803, -1.867]],
      scale: [1.0, 0.7, 1.3], weight: [0.5, 0.3, 0.2],
    },
  },
  {
    id: 'threeModesSlow',
    title: 'Three modes, mixing slowly',
    description: 'Same modes, farther apart: chains linger and hop rarely.',
    code: threeModesCode,
    data: {
      K: 3, D: 5,
      center: [[-2.169, -2.18, 1.056, 1.114, 1.506], [1.244, 2.089, -2.41, 1.23, 0.922], [0.925, 0.09, 1.354, -2.344, -2.428]],
      scale: [1.0, 0.7, 1.3], weight: [0.5, 0.3, 0.2],
    },
  },
  {
    id: 'slowStart',
    title: 'Slow start: a winding valley',
    description: 'Chains crawl along a winding valley for hundreds of draws before reaching the bulk.',
    code: `// A long, narrow valley that winds back and forth before reaching the bulk.
// x1 runs along the valley, x2 across it; z are independent normals for contrast.
data {
  real c;           // center of the bulk along x1
  real<lower=0> g;  // gentle slope pulling x1 toward c (small = slow crawl)
  real A;           // amplitude of the valley's wiggle
  real k;           // wiggle frequency: valley follows x2 = A * sin(k * x1)
  real<lower=0> w;  // valley width
  real straight;    // the valley is straight for x1 > c - straight
}
parameters {
  real x1;
  real x2;
  vector[3] z;
}
model {
  // Smoothed |x1 - c|: constant pull g far away, bulk of width ~1/g around c.
  target += -g * sqrt(square(x1 - c) + 1);
  // Narrow valley along x2 = A sin(k x1), fading to a straight valley near the bulk.
  x2 ~ normal(A * sin(k * x1) * inv_logit(c - straight - x1), w);
  z ~ std_normal();
}
`,
    data: { c: 60, g: 0.7, A: 3, k: 1.5, w: 0.05, straight: 8 },
  },
  {
    id: 'nbaDrive',
    title: 'Real data: NBA drive (hidden Markov model)',
    description: 'Player-tracking data. Early on (during warmup) chains can sit in a second mode, then all drop out of it, each at its own time.',
    code: `// Hidden Markov model that tags a basketball "drive" in SportVU player-tracking data:
// one drive event, 416 frames, with u = 1/speed and v = distance to the hoop.
// Model and data from posteriordb (hmm_drive_0, bball_drive_event_0), originally from
// https://github.com/imadmali/bball-hmm. BSD-3-Clause.
// drive model (exponential dist)
data {
  int<lower=1> K; // number of states (1 = none, 2 = drive)
  int<lower=1> N; // length of process
  array[N] real u; // 1/speed
  array[N] real v; // hoop distance
  matrix<lower=0>[K, K] alpha; // transit prior
}
parameters {
  simplex[K] theta1;
  simplex[K] theta2;
  // enforce an ordering: phi[1] <= phi[2]
  positive_ordered[K] phi; // emission parameter for 1/speed
  positive_ordered[K] lambda; // emission parameter for hoop dist
}
transformed parameters {
  array[K] simplex[K] theta; // transit probs
  theta[1] = theta1;
  theta[2] = theta2;
}
model {
  // priors
  for (k in 1 : K) {
    target += dirichlet_lpdf(theta[k] | alpha[k,  : ]');
  }
  target += normal_lpdf(phi[1] | 0, 1);
  target += normal_lpdf(phi[2] | 3, 1);
  target += normal_lpdf(lambda[1] | 0, 1);
  target += normal_lpdf(lambda[2] | 3, 1);
  // forward algorithm
  {
    array[K] real acc;
    array[N, K] real gamma;
    for (k in 1 : K) {
      gamma[1, k] = exponential_lpdf(u[1] | phi[k])
                    + exponential_lpdf(v[1] | lambda[k]);
    }
    for (t in 2 : N) {
      for (k in 1 : K) {
        for (j in 1 : K) {
          acc[j] = gamma[t - 1, j] + log(theta[j, k])
                   + exponential_lpdf(u[t] | phi[k])
                   + exponential_lpdf(v[t] | lambda[k]);
        }
        gamma[t, k] = log_sum_exp(acc);
      }
    }
    target += log_sum_exp(gamma[N]);
  }
}
generated quantities {
  array[N] int<lower=1, upper=K> z_star;
  real log_p_z_star;
  // Viterbi algorithm
  {
    array[N, K] int back_ptr;
    array[N, K] real best_logp;
    for (k in 1 : K) {
      best_logp[1, K] = exponential_lpdf(u[1] | phi[k])
                        + exponential_lpdf(v[1] | lambda[k]);
    }
    for (t in 2 : N) {
      for (k in 1 : K) {
        best_logp[t, k] = negative_infinity();
        for (j in 1 : K) {
          real logp;
          logp = best_logp[t - 1, j] + log(theta[j, k])
                 + exponential_lpdf(u[t] | phi[k])
                 + exponential_lpdf(v[t] | lambda[k]);
          if (logp > best_logp[t, k]) {
            back_ptr[t, k] = j;
            best_logp[t, k] = logp;
          }
        }
      }
    }
    log_p_z_star = max(best_logp[N]);
    for (k in 1 : K) {
      if (best_logp[N, k] == log_p_z_star) {
        z_star[N] = k;
      }
    }
    for (t in 1 : (N - 1)) {
      z_star[N - t] = back_ptr[N - t + 1, z_star[N - t + 1]];
    }
  }
}
`,
    dataUrl: 'data/nba-drive.json',
    channels: ['lp__', 'theta2.1', 'phi.1', 'phi.2', 'lambda.1', 'lambda.2'],
    scatter: ['phi.2', 'lambda.2'],
  },
  {
    id: 'ovarian',
    title: 'Real data: ovarian cancer (horseshoe, 1536 genes)',
    description: 'Over 3,000 parameters. The coefficient of gene 93 keeps switching between shrunk to zero and selected. Sampling takes a minute or two.',
    code: `// Sparse logistic regression with a regularized horseshoe prior: ovarian cancer
// microarray data, 54 patients and 1536 gene-expression predictors.
// Model and data from posteriordb (logistic_regression_rhs, ovarian). BSD-3-Clause.
data {
  int<lower=0> n; // number of observations
  int<lower=0> d; // number of predictors
  array[n] int<lower=0, upper=1> y; // outputs
  matrix[n, d] x; // inputs
  real<lower=0> scale_icept; // prior std for the intercept
  real<lower=0> scale_global; // scale for the half-t prior for tau
  real<lower=1> nu_global; // degrees of freedom for the half-t priors for tau
  real<lower=1> nu_local; // degrees of freedom for the half-t priors for lambdas
  // (nu_local = 1 corresponds to the horseshoe)
  real<lower=0> slab_scale; // for the regularized horseshoe
  real<lower=0> slab_df;
}
parameters {
  real beta0;
  vector[d] z; // for non-centered parameterization
  real<lower=0> tau; // global shrinkage parameter
  vector<lower=0>[d] lambda; // local shrinkage parameter
  real<lower=0> caux;
}
transformed parameters {
  vector[d] beta; // regression coefficients
  {
    vector[d] lambda_tilde; // 'truncated' local shrinkage parameter
    real c = slab_scale * sqrt(caux); // slab scale
    lambda_tilde = sqrt(c ^ 2 * square(lambda)
                        ./ (c ^ 2 + tau ^ 2 * square(lambda)));
    beta = z .* lambda_tilde * tau;
  }
}
model {
  // half-t priors for lambdas and tau, and inverse-gamma for c^2
  z ~ std_normal();
  lambda ~ student_t(nu_local, 0, 1);
  tau ~ student_t(nu_global, 0, scale_global * 2);
  caux ~ inv_gamma(0.5 * slab_df, 0.5 * slab_df);
  beta0 ~ normal(0, scale_icept);
  
  y ~ bernoulli_logit_glm(x, beta0, beta);
}
generated quantities {
  vector[n] f = beta0 + x * beta;
  vector[n] log_lik;
  for (i in 1 : n) {
    log_lik[i] = bernoulli_logit_glm_lpmf({y[i]} | [x[i]], beta0, beta);
  }
}
`,
    dataUrl: 'data/ovarian.json',
    draws: 2000,
    channels: ['lp__', 'tau', 'beta0', 'z.93', 'lambda.93', 'beta.93'],
    scatter: ['z.93', 'beta.93'],
  },
]

// JSON with each array kept on one line.
export function formatData(data: Record<string, unknown>): string {
  return JSON.stringify(data, null, 2).replace(/\[\s+([^\]]*?)\s+\]/g, (_, inner: string) => `[${inner.replace(/\s+/g, ' ')}]`)
}
