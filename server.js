const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const nodemailer = require('nodemailer');
const Anthropic = require('@anthropic-ai/sdk');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());

const User = require('./models/User');
const Expense = require('./models/Expense');
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log("MongoDB connected"))
  .catch(err => console.log(err));

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.EMAIL, pass: process.env.EMAIL_PASS }
});

async function sendOtpEmail(email, otp){
  await transporter.sendMail({
    from: process.env.EMAIL, to: email,
    subject: "OTP Verification",
    text: `Your OTP is ${otp}. Valid for 10 minutes.`
  });
}

// REGISTER
app.post('/register', async (req,res)=>{
  const { name, email, password } = req.body;
  if(!name||!email||!password) return res.send("All fields required");
  let user = await User.findOne({ email });
  const otp = Math.floor(100000+Math.random()*900000).toString();
  const otpExpires = new Date(Date.now()+10*60*1000);
  if(!user){ user = new User({ name, email, password, otp, otpExpires, verified:false }); }
  else { user.otp=otp; user.otpExpires=otpExpires; }
  await user.save();
  await sendOtpEmail(email, otp);
  res.send("OTP sent to your email");
});

// VERIFY OTP
app.post('/verify-otp', async (req,res)=>{
  const { email, otp } = req.body;
  const user = await User.findOne({ email });
  if(!user) return res.send("User not found");
  if(user.otp===otp && user.otpExpires>new Date()){
    user.verified=true; user.otp=null; user.otpExpires=null;
    await user.save();
    return res.send("Account created successfully");
  }
  return res.send("Invalid or expired OTP");
});

// ✅ LOGIN — returns full name so avatar initial is always correct
app.post('/login', async (req,res)=>{
  const { email, password } = req.body;
  const user = await User.findOne({ email });
  if(!user) return res.json({ success:false, message:"User not found" });
  if(!user.verified) return res.json({ success:false, message:"Verify OTP first" });
  if(user.password!==password) return res.json({ success:false, message:"Wrong password" });
  res.json({ success:true, name:user.name, userId:user._id, email:user.email });
});

// NLP PARSE
app.post('/parse-expense', async (req,res)=>{
  const { text } = req.body;
  try {
    const response = await anthropic.messages.create({
      model: "claude-3-haiku-20240307",
      max_tokens: 200,
      messages:[{ role:"user", content:`Extract expense details from this text and return ONLY JSON:
{
  "amount": number,
  "category": "food | rent | shopping | travel | health | fun | other",
  "description": "short description",
  "paymentType": "online | offline"
}
Rules: online=gpay/upi/card/paytm/phonepe; offline=cash/hand; default online
Text: "${text}"
Return ONLY the JSON.` }]
    });
    const match = response.content[0].text.match(/\{[\s\S]*\}/);
    const data = JSON.parse(match[0]);
    return res.json({ success:true, data });
  } catch(err) {
    const t = text.toLowerCase();
    const m = t.match(/\d+/);
    const amount = m?parseInt(m[0]):0;
    let category="other";
    if(t.includes("food")||t.includes("lunch")||t.includes("dinner")||t.includes("breakfast")||t.includes("eat")||t.includes("swiggy")||t.includes("zomato")) category="food";
    else if(t.includes("rent")) category="rent";
    else if(t.includes("shop")||t.includes("bought")||t.includes("purchase")||t.includes("amazon")||t.includes("flipkart")) category="shopping";
    else if(t.includes("travel")||t.includes("bus")||t.includes("auto")||t.includes("cab")||t.includes("uber")||t.includes("ola")||t.includes("train")) category="travel";
    else if(t.includes("medicine")||t.includes("tablet")||t.includes("doctor")||t.includes("hospital")) category="health";
    else if(t.includes("movie")||t.includes("game")||t.includes("fun")||t.includes("party")||t.includes("netflix")) category="fun";
    const paymentType=(t.includes("cash")||t.includes("offline"))?"offline":"online";
    return res.json({ success:true, data:{ amount, category, description:text, paymentType } });
  }
});

// ADD EXPENSE
app.post('/add-expense', async (req,res)=>{
  try {
    const { userId, amount, category, description, paymentType } = req.body;
    const user = await User.findById(userId);
    if(!user) return res.json({ success:false, message:'User not found' });
    const expense = new Expense({
      userId: new mongoose.Types.ObjectId(userId),
      title: description||category,
      amount, category,
      paymentType: paymentType||'online',
      type: 'expense'
    });
    await expense.save();
    user.balance -= amount;
    await user.save();
    res.json({ success:true });
  } catch(err){ console.error(err); res.json({ success:false }); }
});

// ADD INCOME
app.post('/add-income', async (req,res)=>{
  try {
    const { userId, amount, description, paymentType } = req.body;
    const user = await User.findById(userId);
    if(!user) return res.json({ success:false });
    const income = new Expense({
      userId: new mongoose.Types.ObjectId(userId),
      title: description||'Income',
      amount, category:'income',
      paymentType: paymentType||'online',
      type: 'income'
    });
    await income.save();
    user.balance += amount;
    user.totalIncome = (user.totalIncome||0) + amount;
    await user.save();
    res.json({ success:true });
  } catch(err){ res.json({ success:false }); }
});

// GET ALL TRANSACTIONS
app.get('/expenses/:userId', async (req,res)=>{
  try {
    const expenses = await Expense.find({
      userId: new mongoose.Types.ObjectId(req.params.userId)
    }).sort({ date:-1 });
    res.json(expenses);
  } catch(err){ console.error(err); res.json([]); }
});

// GET BALANCE
app.get('/balance/:userId', async (req,res)=>{
  try {
    const user = await User.findById(req.params.userId);
    if(!user) return res.json({ balance:0, totalIncome:0, totalSpent:0 });
    const totalSpent = await Expense.aggregate([
      { $match:{ userId:new mongoose.Types.ObjectId(req.params.userId), type:'expense' } },
      { $group:{ _id:null, total:{ $sum:'$amount' } } }
    ]);
    res.json({
      balance: user.balance,
      totalIncome: user.totalIncome||0,
      totalSpent: totalSpent[0]?.total||0
    });
  } catch(err){ res.json({ balance:0, totalIncome:0, totalSpent:0 }); }
});

// EDIT EXPENSE
app.put('/expense/:id', async (req,res)=>{
  try {
    const { amount, category, title, paymentType } = req.body;
    const old = await Expense.findById(req.params.id);
    if(!old) return res.json({ success:false });
    const diff = amount - old.amount;
    await Expense.findByIdAndUpdate(req.params.id, { amount, category, title, paymentType });
    if(old.type==='expense') await User.findByIdAndUpdate(old.userId, { $inc:{ balance:-diff } });
    else await User.findByIdAndUpdate(old.userId, { $inc:{ balance:diff, totalIncome:diff } });
    res.json({ success:true });
  } catch(err){ res.json({ success:false }); }
});

// DELETE EXPENSE
app.delete('/expense/:id', async (req,res)=>{
  try {
    const exp = await Expense.findById(req.params.id);
    if(!exp) return res.json({ success:false });
    await Expense.findByIdAndDelete(req.params.id);
    if(exp.type==='expense') await User.findByIdAndUpdate(exp.userId, { $inc:{ balance:exp.amount } });
    else await User.findByIdAndUpdate(exp.userId, { $inc:{ balance:-exp.amount, totalIncome:-exp.amount } });
    res.json({ success:true });
  } catch(err){ res.json({ success:false }); }
});

// CALENDAR
app.get('/calendar/:userId/:year/:month', async (req,res)=>{
  try {
    const { userId, year, month } = req.params;
    const start = new Date(parseInt(year), parseInt(month)-1, 1);
    const end = new Date(parseInt(year), parseInt(month), 0, 23, 59, 59);
    const expenses = await Expense.find({
      userId: new mongoose.Types.ObjectId(userId),
      type: 'expense',
      date: { $gte:start, $lte:end }
    });
    const byDate = {};
    expenses.forEach(e=>{
      const d = new Date(e.date).getDate();
      if(!byDate[d]) byDate[d]={ total:0, items:[] };
      byDate[d].total += e.amount;
      byDate[d].items.push({ _id:e._id, title:e.title||e.category, amount:e.amount, category:e.category, paymentType:e.paymentType });
    });
    res.json(byDate);
  } catch(err){ console.error("Calendar error:", err); res.json({}); }
});

// ANALYSIS
app.get('/analysis/:userId', async (req,res)=>{
  try {
    const expenses = await Expense.find({
      userId: new mongoose.Types.ObjectId(req.params.userId),
      type: 'expense'
    });
    const byCategory={}, byDay={}, byMonth={};
    expenses.forEach(e=>{
      byCategory[e.category]=(byCategory[e.category]||0)+e.amount;
      const day=new Date(e.date).toLocaleDateString('en-IN',{day:'numeric',month:'short'});
      byDay[day]=(byDay[day]||0)+e.amount;
      const month=new Date(e.date).toLocaleDateString('en-IN',{month:'short',year:'numeric'});
      byMonth[month]=(byMonth[month]||0)+e.amount;
    });
    res.json({ byCategory, byDay, byMonth, total:expenses.length });
  } catch(err){ res.json({ byCategory:{}, byDay:{}, byMonth:{}, total:0 }); }
});

// GET PROFILE
app.get('/profile/:userId', async (req,res)=>{
  try {
    const user = await User.findById(req.params.userId).select('-password -otp -otpExpires');
    res.json(user);
  } catch(err){ res.json({}); }
});

// ✅ UPDATE PROFILE — also updates localStorage username so initial updates everywhere
app.put('/profile/:userId', async (req,res)=>{
  try {
    const { name, email, phone } = req.body;
    await User.findByIdAndUpdate(req.params.userId, { name, email, phone });
    res.json({ success:true, name, email, phone });
  } catch(err){ res.json({ success:false }); }
});

// ✅ CHANGE PASSWORD
app.post('/change-password', async (req,res)=>{
  try {
    const { userId, currentPassword, newPassword } = req.body;
    const user = await User.findById(userId);
    if(!user) return res.json({ success:false, message:'User not found' });
    if(user.password !== currentPassword) return res.json({ success:false, message:'Wrong current password!' });
    user.password = newPassword;
    await user.save();
    res.json({ success:true });
  } catch(err){ res.json({ success:false }); }
});

// ✅ DELETE ACCOUNT
app.delete('/delete-account', async (req,res)=>{
  try {
    const { userId, password } = req.body;
    const user = await User.findById(userId);
    if(!user) return res.json({ success:false, message:'User not found' });
    if(user.password !== password) return res.json({ success:false, message:'Wrong password!' });
    await Expense.deleteMany({ userId: new mongoose.Types.ObjectId(userId) });
    await User.findByIdAndDelete(userId);
    res.json({ success:true });
  } catch(err){ res.json({ success:false }); }
});

app.listen(process.env.PORT||5000, ()=>console.log("Server running"));