"use strict";

const { hashPassword } = require("./security");

async function seedDemoData(db, config) {
  const existing = db.get("SELECT id FROM users LIMIT 1");
  if (existing) return;

  const passwordHash = await hashPassword("Campus@2026");
  const now = Date.now();
  const minute = 60 * 1000;
  const hour = 60 * minute;

  const people = [
    {
      username: "林小满",
      studentId: "20260001",
      avatarSeed: "lin-xiaoman",
    },
    {
      username: "夜航船",
      studentId: "20260002",
      avatarSeed: "ye-hang-chuan",
    },
    {
      username: "半糖去冰",
      studentId: "20260003",
      avatarSeed: "ban-tang",
    },
    {
      username: "海盐汽水",
      studentId: "20260004",
      avatarSeed: "sea-salt",
    },
  ];

  const userIds = db.transaction((writer) => {
    const statement = writer.prepare(`
      INSERT INTO users (username, student_id, password_hash, avatar_seed, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    return people.map((person) => {
      const result = statement.run(
        person.username,
        person.studentId,
        passwordHash,
        person.avatarSeed,
        now - 14 * 24 * hour,
      );
      return Number(result.lastInsertRowid);
    });
  });

  const posts = [
    {
      userIndex: 0,
      title: "夜色落下时，风把银杏吹成了海",
      body:
        "半夜真的很适合深度思考。关于爱、占有、克制和成全，脑子里有很多没有说完的话。\n\n" +
        "爱当然有自私的一面，我们会期待回应，会害怕失去，也会想成为对方生命里无可替代的那一个。但成熟大概不是假装自己无欲无求，而是在看清私心之后，仍然愿意尊重对方，承担关系，也祝福对方过得好。\n\n" +
        "所以那些跨越了私心的忠诚、克制与成全，才显得格外有分量。",
      createdAt: now - 18 * minute,
      images: [
        {
          imagePath: "/demo/night-campus.jpg",
          thumbnailPath: "/demo/night-campus.jpg",
          width: 1440,
          height: 960,
        },
      ],
    },
    {
      userIndex: 1,
      title: "",
      body:
        "看到一个辩题：如果你爱的人意外离世，你有一次复活她的机会，但活下来后她永远不会爱上你，你会怎么选？\n\n" +
        "我大概还是会救。不是因为我有多高尚，而是很难接受她的人生止步于此。爱一个人，最终还是希望她好好生活，哪怕那份生活里没有我。",
      createdAt: now - 1.2 * hour,
      images: [],
    },
    {
      userIndex: 2,
      title: "图书馆四楼靠窗的位置",
      body:
        "下午四点以后光会一点点挪到桌面上，连翻书的声音都变得很轻。今天背完了一整章，奖励自己一杯热拿铁。",
      createdAt: now - 3 * hour,
      images: [
        {
          imagePath: "/demo/library-light.jpg",
          thumbnailPath: "/demo/library-light.jpg",
          width: 1440,
          height: 960,
        },
      ],
    },
    {
      userIndex: 3,
      title: "二食堂的铁锅焖面有人试过吗",
      body:
        "新窗口排了二十分钟，分量比想象中大，土豆和豆角都很入味。两个人分一份刚好，一个人吃到后面会有一点点咸。",
      createdAt: now - 7 * hour,
      images: [],
    },
    {
      userIndex: 1,
      title: "",
      body:
        "最近循环的一首歌里有一句歌词：我们都在等一个不需要解释的拥抱。希望你今天也能被稳稳接住。",
      createdAt: now - 26 * hour,
      images: [],
    },
  ];

  const postIds = db.transaction((writer) => {
    const postStatement = writer.prepare(`
      INSERT INTO posts
        (user_id, client_id, title, body, is_public, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `);
    const imageStatement = writer.prepare(`
      INSERT INTO post_images
        (post_id, image_path, thumbnail_path, width, height, position, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    return posts.map((post, index) => {
      const result = postStatement.run(
        userIds[post.userIndex],
        `seed-post-${index + 1}`,
        post.title,
        post.body,
        post.createdAt,
        post.createdAt,
      );
      const postId = Number(result.lastInsertRowid);
      post.images.forEach((image, position) => {
        imageStatement.run(
          postId,
          image.imagePath,
          image.thumbnailPath,
          image.width,
          image.height,
          position,
          post.createdAt,
        );
      });
      return postId;
    });
  });

  const commentRows = [
    [postIds[0], userIds[1], "看到最后一句的时候，刚好有一阵风吹过窗边。", now - 12 * minute],
    [postIds[0], userIds[2], "承认私心之后仍然选择尊重，这句话很打动我。", now - 8 * minute],
    [postIds[1], userIds[0], "“希望她好好生活，哪怕生活里没有我”，太难了。", now - 54 * minute],
    [postIds[1], userIds[3], "两种选择都能理解，重要的是不把自己的遗憾变成别人的负担。", now - 40 * minute],
    [postIds[2], userIds[3], "这束光也太适合发呆了。", now - 2.4 * hour],
    [postIds[3], userIds[2], "微辣更好吃，建议加一份小酥肉。", now - 6 * hour],
  ];

  const likeRows = [
    [postIds[0], userIds[0]],
    [postIds[0], userIds[1]],
    [postIds[0], userIds[2]],
    [postIds[0], userIds[3]],
    [postIds[1], userIds[0]],
    [postIds[1], userIds[2]],
    [postIds[2], userIds[0]],
    [postIds[2], userIds[1]],
    [postIds[2], userIds[3]],
    [postIds[3], userIds[0]],
    [postIds[4], userIds[2]],
  ];

  db.transaction((writer) => {
    const commentStatement = writer.prepare(`
      INSERT INTO comments (post_id, user_id, body, created_at)
      VALUES (?, ?, ?, ?)
    `);
    for (const row of commentRows) commentStatement.run(...row);

    const likeStatement = writer.prepare(`
      INSERT OR IGNORE INTO likes (post_id, user_id, created_at)
      VALUES (?, ?, ?)
    `);
    for (const [postId, userId] of likeRows) {
      likeStatement.run(postId, userId, now);
    }

    writer.exec(`
      UPDATE posts
      SET
        like_count = (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id),
        comment_count = (
          SELECT COUNT(*) FROM comments WHERE comments.post_id = posts.id
        )
    `);
  });

  if (!config.isTest) {
    console.log("Seeded demo campus feed and test accounts.");
  }
}

module.exports = { seedDemoData };
