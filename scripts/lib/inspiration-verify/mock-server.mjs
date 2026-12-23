// Ticket 10 真机验收用本地模拟模型服务：仅监听 127.0.0.1，支持非流式 OpenAI 兼容响应与失败注入。
import http from 'node:http';

export const MOCK_BATCHES = [
  [
    { term: '边际效用', explanation: '每多消费一单位商品，带来的新增满足感通常会逐渐减少。' },
    { term: '机会成本', explanation: '选择一种用途时所放弃的其他用途中价值最高的那一项。' },
    { term: '元认知', explanation: '对自己思考过程的觉察与调节，例如检查自己是否真正理解。' },
    { term: '间隔重复', explanation: '把复习分散到逐渐拉长的时间间隔里，更容易形成长期记忆。' }
  ],
  [
    { term: '锚定效应', explanation: '人们做判断时容易过度依赖最先接触到的那个数字或信息。' },
    { term: '沉没成本', explanation: '已经付出且无法收回的成本，不应再影响对未来的选择。' },
    { term: '框架效应', explanation: '同一件事换一种表述方式，可能会改变人的决策偏好。' },
    { term: '损失厌恶', explanation: '面对同样数量的收益和损失时，损失带来的痛感通常更强。' }
  ],
  [
    { term: '工作记忆', explanation: '在完成当下任务时，短时间保持并操作信息的有限容量系统。' },
    { term: '长时记忆', explanation: '能够长期保存知识与经验，并可在需要时被提取的记忆系统。' },
    { term: '提取练习', explanation: '主动从记忆中回想答案，比反复阅读更能巩固学习效果。' },
    { term: '交错练习', explanation: '把不同类型的问题混合练习，有助于提升辨别与迁移能力。' }
  ],
  [
    { term: '光合作用', explanation: '绿色植物利用光能，把二氧化碳和水合成有机物并释放氧气的过程。' },
    { term: '细胞呼吸', explanation: '细胞分解有机物释放能量，并生成二氧化碳和水的过程。' },
    { term: '酶', explanation: '由细胞产生、能催化生化反应并在反应前后保持自身不变的物质。' },
    { term: '稳态', explanation: '生物体通过调节机制维持内部环境相对稳定的状态。' }
  ],
  [
    { term: '需求价格弹性', explanation: '商品价格变动百分之一时，需求量相应变动的百分比。' },
    { term: '消费者剩余', explanation: '消费者愿意支付的最高价格与实际支付价格之间的差额。' },
    { term: '生产者剩余', explanation: '生产者实际得到的价格与其愿意接受的最低价格之间的差额。' },
    { term: '边际成本', explanation: '每多生产一单位产品所增加的总成本。' }
  ],
  [
    { term: '牛顿第一定律', explanation: '物体在不受外力作用时，保持静止或匀速直线运动状态不变。' },
    { term: '动量守恒', explanation: '系统不受外力或合外力为零时，系统总动量保持不变。' },
    { term: '机械能守恒', explanation: '只有重力或弹力做功时，动能与势能的总和保持不变。' },
    { term: '简谐运动', explanation: '回复力与位移成正比且方向相反的周期性运动。' }
  ]
];

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startMockInspirationServer() {
  const requests = [];
  const sockets = new Set();
  let pendingFailureStatus = null;
  let successCount = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid json' } }));
      return;
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const record = {
      index: requests.length + 1,
      path: url.pathname,
      model: typeof payload.model === 'string' ? payload.model : '',
      stream: payload.stream === true,
      messageCount: messages.length,
      systemPrompt:
        typeof messages.find((message) => message?.role === 'system')?.content === 'string'
          ? messages.find((message) => message?.role === 'system').content
          : '',
      userPrompt:
        typeof messages.find((message) => message?.role === 'user')?.content === 'string'
          ? messages.find((message) => message?.role === 'user').content
          : '',
      authorizationPresent: typeof req.headers.authorization === 'string',
      failedStatus: null,
      batchIndex: null
    };
    requests.push(record);

    if (pendingFailureStatus !== null) {
      const status = pendingFailureStatus;
      pendingFailureStatus = null;
      record.failedStatus = status;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock injected failure' } }));
      return;
    }

    const batchIndex = successCount % MOCK_BATCHES.length;
    successCount += 1;
    record.batchIndex = batchIndex + 1;
    const content = JSON.stringify(MOCK_BATCHES[batchIndex]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `chatcmpl-inspiration-mock-${record.index}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: record.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop'
          }
        ]
      })
    );
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    failNext(status = 503) {
      pendingFailureStatus = status;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
